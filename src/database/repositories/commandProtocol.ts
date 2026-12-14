
import type { createDatabaseOwner, GuardedRunRequest, SqlRow } from '../databaseOwner';
import { AffectedRowCountError } from '../transactionBoundary';
import { AuthorityQuarantine, authorityWritePredicate, readAuthority, requireAuthority, type AuthorityContext } from './authorityState';
import { canonicalReceipt } from './canonicalReceipt';
import { readRevision, revisionNumber, validateReceipt, sameReceiptContinuity, ReceiptContinuityChangedError, type ReceiptContinuity } from './receiptEvidence';
export { readRevision, revisionNumber };
export type { AuthorityContext };

export type RepositoryDatabase = Pick<ReturnType<typeof createDatabaseOwner>, 'query' | 'transaction'>
    & Partial<Pick<ReturnType<typeof createDatabaseOwner>, 'verifyImportedReceipts' | 'receiptContinuity' | 'commitImportedCommand'>>;

export interface CommandIdentity {
    readonly commandId: string;
    readonly expectedRevision: number;
    readonly authorityEpoch?: string;
}

export interface PreparedIdentity extends CommandIdentity {
    readonly content: string;
}

export function bindableText(value: unknown, field: string): string {
    if (typeof value !== 'string' || /[\u0000\uD800-\uDFFF]/u.test(value)) {
        throw new TypeError(field + ' must be well-formed text without a NUL character');
    }
    return value;
}

export function requiredText(value: unknown, field: string): string {
    const text = bindableText(value, field);
    if (!text.trim()) throw new TypeError(field + ' must be a nonblank string');
    return text;
}

export function checkedFields(value: unknown, allowed: readonly string[], label: string): string[] {
    if (!value || typeof value !== 'object') throw new TypeError(label + ' must be a plain object');
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError(label + ' must be a plain object');
    for (const key of Reflect.ownKeys(value)) {
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !allowed.includes(key) || !field?.enumerable || !('value' in field)) {
            throw new TypeError(label + ' contains unsupported fields');
        }
    }
    return Object.keys(value);
}

const repositoryNamespaces = ['player', 'x01', 'classic', 'standard-practice'] as const;
type RepositoryNamespace = typeof repositoryNamespaces[number];

export function prepareIdentity(command: CommandIdentity, namespace: RepositoryNamespace, kind: string, mutation: readonly unknown[]): PreparedIdentity {
    const commandId = requiredText(command.commandId, 'Command ID');
    const { expectedRevision } = command;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
        throw new TypeError('Expected revision must be a nonnegative safe integer with room to advance');
    }
    const { authorityEpoch } = command;
    return { commandId, expectedRevision, authorityEpoch,
        content: JSON.stringify(authorityEpoch === undefined
            ? [1, namespace, kind, expectedRevision, mutation]
            : [2, authorityEpoch, namespace, kind, expectedRevision, mutation]) };
}

export type ReceiptState = { status: 'committed'; committedRevision: number } | { status: 'conflict' } | { status: 'stale'; revision: number };

export function receiptState(command: PreparedIdentity, revision: number, receipts: SqlRow[], acknowledged: boolean,
    floor = 0, epoch?: string): ReceiptState | undefined {
    if (command.authorityEpoch !== epoch) throw new AuthorityQuarantine('epoch');
    if (command.expectedRevision < floor) throw new AuthorityQuarantine('pre-baseline');
    const expectedSlot = command.expectedRevision + 1;
    try {
        if (epoch !== undefined && command.expectedRevision > revision) throw new Error('Command expects a future revision');
        const seen = receipts.map(row => validateReceipt(row, revision, floor, epoch));
        const sameId = seen.find(row => row.id === command.commandId);
        const occupant = seen.find(row => row.slot === expectedSlot);
        const relevant = (sameId ? 1 : 0) + (occupant && occupant !== sameId ? 1 : 0);
        if (seen.length !== relevant) throw new Error('Unexpected receipt lookup result');
        if (sameId?.content === command.content && sameId === occupant) {
            return { status: 'committed', committedRevision: expectedSlot };
        }
        if (acknowledged) throw new Error('Exact committed command receipt could not be found');
        if (expectedSlot <= revision && !occupant) throw new Error('Advanced game revision has no receipt for the expected command slot');
        if (sameId) return { status: 'conflict' };
        if (occupant || command.expectedRevision > revision) return { status: 'stale', revision };
    } catch (error) {
        if (epoch !== undefined) throw new AuthorityQuarantine('receipt', error);
        throw error;
    }
}

export type CommandFailure =
    | { status: 'uncertain'; cause: unknown }
    | { status: 'quarantined'; reason: AuthorityQuarantine['reason']; cause: unknown };

export function commandFailure(cause: unknown): CommandFailure {
    return cause instanceof AuthorityQuarantine
        ? { status: 'quarantined', reason: cause.reason, cause }
        : { status: 'uncertain', cause };
}

export function createCommandAuthority(database: RepositoryDatabase, scope: AuthorityContext) {
    const context = scope.kind === 'imported' ? { ...scope, manifest: { ...scope.manifest } } : scope;
    const epoch = context.kind === 'imported' ? context.manifest.authorityEpoch : context.kind === 'fresh' ? context.epoch : undefined;
    let verified: { revision: number; continuity: ReceiptContinuity } | undefined;
    let generation = 0;
    function invalidate() { verified = undefined; generation++; }

    async function captureContinuity() {
        if (context.kind !== 'imported' && context.kind !== 'fresh') return undefined;
        if (!context.lease.isCurrent() || !database.receiptContinuity) {
            invalidate();
            throw new AuthorityQuarantine('authority');
        }
        return database.receiptContinuity();
    }

    async function checkReady(revision: number, plannedAt?: ReceiptContinuity) {
        if (context.kind !== 'imported' && context.kind !== 'fresh') return;
        const current = await captureContinuity();
        if (!current || !plannedAt || !sameReceiptContinuity(current, plannedAt)) {
            invalidate();
            throw new AuthorityQuarantine('authority', new ReceiptContinuityChangedError());
        }
        if (verified?.revision === revision && sameReceiptContinuity(verified.continuity, current)) return;
        invalidate();
        const ticket = generation;
        if (!database.verifyImportedReceipts) throw new AuthorityQuarantine('authority');
        const result = await database.verifyImportedReceipts(context);
        const after = await captureContinuity();
        if (ticket !== generation || result.revision !== revision || !after || !sameReceiptContinuity(current, after)) {
            throw new AuthorityQuarantine('authority', new ReceiptContinuityChangedError());
        }
        verified = { revision, continuity: after };
    }

    function inspect(revision: number, row: SqlRow | null) {
        try { return requireAuthority(context, row, revision); }
        catch (error) { invalidate(); throw error; }
    }

    function observe(command: PreparedIdentity, revision: number, row: SqlRow | null, receipts: SqlRow[], sealed: boolean) {
        const { floor, epoch } = inspect(revision, row);
        return receiptState(command, revision, receipts, sealed, floor, epoch);
    }

    function reads(command: PreparedIdentity) {
        return [readRevision, readAuthority(context),
            { kind: 'all', sql: 'SELECT command_id, command_content, committed_revision FROM command_receipts WHERE command_id = ? OR committed_revision = ?',
                params: [command.commandId, command.expectedRevision + 1] }] as const;
    }

    async function commit(command: PreparedIdentity, writes: GuardedRunRequest[], plannedAt?: ReceiptContinuity) {
        if (epoch !== undefined) {
            if (command.authorityEpoch !== epoch) throw new AuthorityQuarantine('epoch');
            if (!plannedAt || !database.commitImportedCommand) throw new AuthorityQuarantine('authority');
            if (verified?.revision !== command.expectedRevision || !sameReceiptContinuity(verified.continuity, plannedAt)) {
                throw new ReceiptContinuityChangedError();
            }
        }
        const predicate = authorityWritePredicate(context);
        if (context.kind === 'isolated-legacy' && command.authorityEpoch !== undefined) {
            throw new AuthorityQuarantine('epoch');
        }
        canonicalReceipt(command.content, command.authorityEpoch);
        const guard = context.kind === 'imported' ? [context.lease.writeGuard()] :
            context.kind === 'fresh' ? [context.lease.pendingGuard(command.commandId, command.expectedRevision, command.content)] : [];
        if (guard.length && guard[0].expectedChanges !== 1) throw new AuthorityQuarantine('authority');
        const ticket = generation;
        const requests: GuardedRunRequest[] = [
            ...guard,
            { kind: 'run', expectedChanges: 1,
                sql: 'UPDATE game_revision SET revision = revision + 1 WHERE id = 1 AND revision = ? AND ' + predicate.sql,
                params: [command.expectedRevision, ...predicate.params] },
            { kind: 'run', expectedChanges: 1,
                sql: 'INSERT INTO command_receipts (command_id, command_content, committed_revision) VALUES (?, ?, ?) ON CONFLICT(command_id) DO NOTHING',
                params: [command.commandId, command.content, command.expectedRevision + 1] },
            ...writes,
        ];
        try {
            if (plannedAt && database.commitImportedCommand) {
                const continuity = await database.commitImportedCommand(plannedAt, requests,
                    context.kind === 'fresh' ? command : undefined);
                if (ticket === generation) verified = { revision: command.expectedRevision + 1, continuity };
            } else {
                await database.transaction(requests);
            }
        } catch (error) {
            invalidate();
            if (guard.length && error instanceof AffectedRowCountError && error.statementIndex === 0) {
                throw new AuthorityQuarantine('authority', error);
            }
            throw error;
        }
    }

    async function probe(command: PreparedIdentity, sealed = false) {
        const [row, authority, receipts] = await database.transaction(reads(command));
        return observe(command, revisionNumber(row), authority, receipts, sealed);
    }

    return {
        database, reads, observe, probe, captureContinuity, checkReady, commit, invalidate, inspect,
        read: readAuthority(context),
        epoch, checksAllReads: context.kind === 'fresh',
    };
}

export type CommandAuthority = ReturnType<typeof createCommandAuthority>;

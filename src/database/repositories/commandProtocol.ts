
import type { createDatabaseOwner, GuardedRunRequest, SqlRow } from '../databaseOwner';

export type RepositoryDatabase = Pick<ReturnType<typeof createDatabaseOwner>, 'query' | 'transaction'>;

export interface CommandIdentity {
    readonly commandId: string;
    readonly expectedRevision: number;
}

export interface PreparedIdentity extends CommandIdentity {
    readonly content: string;
}

export const readRevision = { kind: 'first', sql: 'SELECT revision FROM game_revision WHERE id = 1' } as const;

export function revisionNumber(row: SqlRow | null): number {
    const revision = row?.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('Missing or invalid game revision');
    }
    return revision;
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
    return { commandId, expectedRevision, content: JSON.stringify([1, namespace, kind, expectedRevision, mutation]) };
}

export function commandWrites(command: PreparedIdentity): GuardedRunRequest[] {
    return [
        { kind: 'run', expectedChanges: 1, sql: 'UPDATE game_revision SET revision = revision + 1 WHERE id = 1 AND revision = ?',
            params: [command.expectedRevision] },
        { kind: 'run', expectedChanges: 1,
            sql: 'INSERT INTO command_receipts (command_id, command_content, committed_revision) VALUES (?, ?, ?) ON CONFLICT(command_id) DO NOTHING',
            params: [command.commandId, command.content, command.expectedRevision + 1] },
    ];
}

export function readReceipts(command: PreparedIdentity) {
    return { kind: 'all', sql: 'SELECT command_id, command_content, committed_revision FROM command_receipts WHERE command_id = ? OR committed_revision = ?',
        params: [command.commandId, command.expectedRevision + 1] } as const;
}

type ReceiptState = { status: 'committed'; committedRevision: number } | { status: 'conflict' } | { status: 'stale'; revision: number };

export function receiptState(command: PreparedIdentity, revision: number, receipts: SqlRow[], acknowledged: boolean): ReceiptState | undefined {
    const committedRevision = command.expectedRevision + 1;
    for (const receipt of receipts) {
        requiredText(receipt.command_id, 'Stored command ID');
        if (typeof receipt.command_content !== 'string' || typeof receipt.committed_revision !== 'number'
            || !Number.isSafeInteger(receipt.committed_revision) || receipt.committed_revision < 1
            || receipt.committed_revision > revision) throw new Error('Invalid command receipt or game revision');
        const content: unknown = JSON.parse(receipt.command_content);
        if (!Array.isArray(content) || content.length !== 5 || content[0] !== 1
            || !repositoryNamespaces.some(namespace => namespace === content[1]) || typeof content[2] !== 'string' || content[2].trim() === ''
            || content[3] !== receipt.committed_revision - 1 || !Array.isArray(content[4])) {
            throw new Error('Invalid stored command content');
        }
    }
    const receipt = receipts.find(row => row.command_id === command.commandId);
    if (receipt) {
        if (receipt.command_content !== command.content) return { status: 'conflict' };
        if (receipt.committed_revision !== committedRevision) throw new Error('Command receipt and game revision disagree');
        return { status: 'committed', committedRevision };
    }
    if (acknowledged) throw new Error('Committed command receipt could not be found');
    if (revision >= committedRevision && receipts.length === 0) {
        throw new Error('Advanced game revision has no receipt for the expected command slot');
    }
    if (revision !== command.expectedRevision) return { status: 'stale', revision };
}

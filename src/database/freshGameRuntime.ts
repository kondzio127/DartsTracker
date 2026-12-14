import { createPersistenceCoordinator } from '../application/persistenceCoordinator';
import type { GameCommand } from '../application/pendingCommand';
import { createDatabaseOwner, type DatabaseConnection, type FreshCommitEvidence, type SqlRow } from './databaseOwner';
import { createGameCommandJournal, pendingCommandGuard } from './gameCommandJournal';
import { freshGameMigrations, readSchemaVersion } from './migrations';
import { createRepositoryPorts } from './repositoryPersistence';
import { AuthorityQuarantine, freshAuthorityRead, type AuthorityContext } from './repositories/authorityState';
import { isAuthorityEpoch } from './repositories/canonicalReceipt';
import { runTransaction } from './transactionBoundary';

type BoundInstallation = { readonly state: 'provisioning' | 'established'; readonly path: string; readonly epoch: string };
export type InstallationRecord = { readonly state: 'new'; readonly path: string } | BoundInstallation;

/** Independently trusted by the harness. Read and CAS must preserve the record across process loss. */
export interface InstallationBinding {
    read(): Promise<InstallationRecord | null>;
    compareAndSet(expected: InstallationRecord, next: InstallationRecord): Promise<boolean>;
}

export interface FreshRuntimeHost {
    readonly path: string;
    readonly binding: InstallationBinding;
    newEpoch(): string | Promise<string>;
    requireVacant(): void | Promise<void>;
    createReservedFile(): DatabaseConnection | Promise<DatabaseConnection>;
    openExisting(prove: (probe: DatabaseConnection) => Promise<void>): Promise<DatabaseConnection>;
    openScratch(): DatabaseConnection | Promise<DatabaseConnection>;
    verifyRevision?(db: DatabaseConnection, epoch: string): Promise<void>;
    readonly commitEvidence?: FreshCommitEvidence;
    release(): void | Promise<void>;
}

const schemaSql = 'SELECT name, type, tbl_name, sql FROM sqlite_schema ORDER BY name';
const seedTables = new Set(['game_revision', 'practice_format', 'game_history_order', 'game_store_identity']);
const fingerprint = (rows: SqlRow[]) => JSON.stringify(rows.map(row => [row.name, row.type, row.tbl_name,
    typeof row.sql === 'string' ? row.sql.replace(/\r\n/g, '\n') : row.sql]));

async function referenceSchema(scratch: DatabaseConnection) {
    try {
        for (const migration of freshGameMigrations) await scratch.execAsync(migration.sql);
        const rows = await scratch.getAllAsync<SqlRow>(schemaSql);
        return {
            schema: fingerprint(rows),
            emptyTables: rows.filter(row => row.type === 'table' && !seedTables.has(String(row.name))).map(row => row.name),
        };
    } finally { await scratch.closeAsync(); }
}

function sameBinding(left: InstallationRecord | null, right: InstallationRecord) {
    return left?.path === right.path && left.state === right.state
        && (right.state === 'new' || ('epoch' in left && left.epoch === right.epoch));
}

export async function openFreshRuntime(host: FreshRuntimeHost, metadata: { id(): string; now(): string }) {
    const { path, binding } = host;
    let bound: BoundInstallation;
    let mayCreate = false;
    let createdConnection = false;
    let active = false;
    let shuttingDown = false;
    let schemaCookie: number | undefined;
    let schema: Awaited<ReturnType<typeof referenceSchema>>;
    const isCurrent = () => active;

    async function requireBinding() {
        let current;
        try { current = await binding.read(); }
        catch (error) { throw new AuthorityQuarantine('authority', error); }
        if (!sameBinding(current, bound)) throw new AuthorityQuarantine('authority');
    }

    async function verifyFile(db: DatabaseConnection) {
        await runTransaction(db, async () => {
            const cookie = (await db.getFirstAsync<SqlRow>('PRAGMA schema_version'))?.schema_version;
            if (typeof cookie !== 'number' || !Number.isSafeInteger(cookie) ||
                (schemaCookie !== undefined && schemaCookie !== cookie) ||
                fingerprint(await db.getAllAsync(schemaSql)) !== schema.schema ||
                (await db.getFirstAsync<SqlRow>('PRAGMA encoding'))?.encoding !== 'UTF-8') {
                throw new Error('Unexpected fresh database schema');
            }
            const authority = freshAuthorityRead(cookie, bound.epoch);
            if ((await db.getFirstAsync<SqlRow>(authority.sql, authority.params))?.fresh !== 1) {
                throw new Error('Fresh database authority or installation identity mismatch');
            }
            if ((await db.getFirstAsync<SqlRow>('PRAGMA quick_check(1)'))?.quick_check !== 'ok' ||
                await db.getFirstAsync('PRAGMA foreign_key_check')) throw new Error('Fresh database integrity check failed');
            if (bound.state === 'provisioning') {
                const baseline = await db.getFirstAsync<SqlRow>(`SELECT
                    (SELECT revision FROM game_revision WHERE id=1) AS revision,
                    (SELECT payload_version FROM practice_format WHERE id=1) AS practice,
                    (SELECT count(*) FROM game_history_order WHERE domain IN ('classic','standard') AND last_position=0) AS lanes,
                    ${schema.emptyTables.map(table => `NOT EXISTS (SELECT 1 FROM ${table})`).join(' AND ')} AS empty`);
                if (baseline?.revision !== 0 || baseline.practice !== 1 || baseline.lanes !== 2 || baseline.empty !== 1) {
                    throw new Error('Provisioned database does not match the fresh baseline');
                }
            }
            await host.verifyRevision?.(db, bound.epoch);
            schemaCookie = cookie;
        });
    }

    async function verifyExistingFile(db: DatabaseConnection, version: number) {
        if (version > 6) throw new Error(`Database version ${version} is newer than supported version 6`);
        if (version !== 6) throw new Error('Existing fresh game database must use schema 006');
        await verifyFile(db);
    }

    const owner = createDatabaseOwner(async () => {
        if (shuttingDown) throw new Error('Fresh database owner is closed');
        await requireBinding();
        if (shuttingDown) throw new Error('Fresh database owner closed during reopen');
        createdConnection = mayCreate;
        mayCreate = false;
        if (createdConnection) return host.createReservedFile();
        return host.openExisting(async probe => {
            await verifyExistingFile(probe, await readSchemaVersion(probe));
            await requireBinding();
        });
    }, freshGameMigrations, {
        evidence: host.commitEvidence,
        async checkCurrent() {
            if (!isCurrent()) throw new AuthorityQuarantine('authority');
            await requireBinding();
        },
        async checkOpen(db, version) {
            if (createdConnection) {
                if (version !== 0 || await db.getFirstAsync('SELECT 1 FROM sqlite_schema LIMIT 1')) {
                    throw new Error('Reserved file is not an empty fresh database');
                }
                return bound.epoch;
            }
            await verifyExistingFile(db, version);
            return undefined;
        },
    });

    try {
        const record = await binding.read();
        if (!record || record.path !== path) throw new Error('Trusted installation binding is missing or mismatched');
        schema = await referenceSchema(await host.openScratch());
        if (record.state === 'new') {
            await host.requireVacant();
            bound = { state: 'provisioning', path, epoch: await host.newEpoch() };
            if (!isAuthorityEpoch(bound.epoch)) throw new Error('Invalid generated installation epoch');
            if (!await binding.compareAndSet(record, bound)) throw new Error('Installation provisioning reservation was lost');
            mayCreate = true;
        } else {
            if ((record.state !== 'provisioning' && record.state !== 'established') || !isAuthorityEpoch(record.epoch)) {
                throw new Error('Invalid trusted installation binding');
            }
            bound = { ...record };
        }
        await owner.initialize();
        if (createdConnection) {
            // Prove the identity and untouched baseline on the existing-only path before binding establishment.
            await owner.close();
            await owner.initialize();
        }
        if (bound.state === 'provisioning') {
            const established = { ...bound, state: 'established' } as const;
            if (!await binding.compareAndSet(bound, established) || !sameBinding(await binding.read(), established)) {
                throw new Error('Installation binding establishment was not confirmed');
            }
            bound = established;
        }
        if (schemaCookie === undefined) throw new Error('Fresh database schema was not verified');
        active = true;
        let dispatching: GameCommand | undefined;
        const context: Extract<AuthorityContext, { kind: 'fresh' }> = {
            kind: 'fresh', epoch: bound.epoch, schemaCookie,
            lease: {
                isCurrent,
                pendingGuard(id, revision, content) {
                    if (!dispatching) throw new AuthorityQuarantine('pending');
                    return pendingCommandGuard(dispatching, context.epoch, id, revision, content);
                },
            },
        };
        const ports = createRepositoryPorts(owner, context);
        const coordinator = createPersistenceCoordinator({
            ...ports,
            validate(input) {
                return input.command.authorityEpoch === context.epoch ? ports.validate(input) : 'authority-epoch';
            },
            async execute(input) {
                dispatching = input;
                try { return await ports.execute(input); }
                finally { dispatching = undefined; }
            },
        }, createGameCommandJournal(owner, context), metadata);
        const recovery = await coordinator.recover();
        let closing: Promise<void> | undefined;
        return Object.freeze({
            coordinator, recovery, authorityEpoch: bound.epoch,
            async close() {
                closing ??= (async () => {
                    await coordinator.dispose();
                    shuttingDown = true;
                    active = false;
                    await owner.close();
                    await host.release();
                })().catch(error => { closing = undefined; throw error; });
                return closing;
            },
        });
    } catch (error) {
        shuttingDown = true;
        active = false;
        await owner.close();
        await host.release();
        throw error;
    }
}

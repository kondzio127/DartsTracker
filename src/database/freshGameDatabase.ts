/// <reference types="node" />
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createPersistenceCoordinator } from '../application/persistenceCoordinator';
import type { GameCommand } from '../application/pendingCommand';
import { createDatabaseOwner, type DatabaseConnection, type SqlParams, type SqlRow } from './databaseOwner';
import { createGameCommandJournal, pendingCommandGuard } from './gameCommandJournal';
import { freshGameMigrations } from './migrations';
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

const reservedPaths = new Set<string>();
const schemaSql = 'SELECT name, type, tbl_name, sql FROM sqlite_schema ORDER BY name';
const seedTables = new Set(['game_revision', 'practice_format', 'game_history_order', 'game_store_identity']);
const fingerprint = (rows: SqlRow[]) => JSON.stringify(rows.map(row => [row.name, row.type, row.tbl_name,
    typeof row.sql === 'string' ? row.sql.replace(/\r\n/g, '\n') : row.sql]));

function referenceSchema() {
    const scratch = new DatabaseSync(':memory:');
    try {
        for (const migration of freshGameMigrations) scratch.exec(migration.sql);
        const rows = scratch.prepare(schemaSql).all();
        return {
            schema: fingerprint(rows),
            emptyTables: rows.filter(row => row.type === 'table' && !seedTables.has(String(row.name))).map(row => row.name),
        };
    } finally { scratch.close(); }
}

function desktopConnection(uri: string): DatabaseConnection {
    const db = new DatabaseSync(uri, { allowExtension: false });
    return {
        execAsync: async sql => db.exec(sql),
        runAsync: async (sql, params) => {
            const result = db.prepare(sql).run(...params);
            return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
        },
        getFirstAsync: async <T>(sql: string, params: SqlParams = []) => (db.prepare(sql).get(...params) ?? null) as T | null,
        getAllAsync: async <T>(sql: string, params: SqlParams = []) => db.prepare(sql).all(...params) as T[],
        isInTransactionAsync: async () => db.isTransaction,
        closeAsync: async () => db.close(),
    };
}

function exists(path: string) {
    return lstatSync(path, { throwIfNoEntry: false });
}

function sameBinding(left: InstallationRecord | null, right: InstallationRecord) {
    return left?.path === right.path && left.state === right.state
        && (right.state === 'new' || ('epoch' in left && left.epoch === right.epoch));
}

/** Open under exclusive harness control of the database, sidecars, and installation record. */
export async function openFreshGameDatabase(options: {
    path: string;
    binding: InstallationBinding;
    metadata: { id(): string; now(): string };
    /** Internal adapter seam for deterministic desktop transport faults. The URI always uses mode=rw. */
    connect?: (uri: string) => DatabaseConnection | Promise<DatabaseConnection>;
}) {
    const requested = resolve(options.path);
    const path = join(realpathSync.native(dirname(requested)), basename(requested));
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (reservedPaths.has(key)) throw new Error('Fresh database already has an owner');
    reservedPaths.add(key);

    const { binding } = options;
    let bound: BoundInstallation;
    let mayCreate = false;
    let createdConnection = false;
    let active = false;
    let shuttingDown = false;
    let schemaCookie: number | undefined;
    let schema: ReturnType<typeof referenceSchema>;
    const isCurrent = () => active && reservedPaths.has(key);
    const hasSidecars = () => ['-wal', '-shm', '-journal'].some(suffix => exists(path + suffix));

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
            schemaCookie = cookie;
        });
    }

    const owner = createDatabaseOwner(async () => {
        if (shuttingDown) throw new Error('Fresh database owner is closed');
        if (!sameBinding(await binding.read(), bound)) throw new Error('Installation binding changed before opening SQLite');
        if (shuttingDown) throw new Error('Fresh database owner closed during reopen');
        createdConnection = mayCreate;
        mayCreate = false;
        if (createdConnection) {
            if (hasSidecars()) throw new Error('Unexpected SQLite sidecars at provisioning');
            closeSync(openSync(path, 'wx', 0o600));
        }
        const file = exists(path);
        if (!file?.isFile() || file.nlink !== 1) throw new Error('Fresh database is missing or has an unsupported file identity');
        const uri = pathToFileURL(path);
        uri.searchParams.set('mode', 'rw');
        return (options.connect ?? desktopConnection)(uri.href);
    }, freshGameMigrations, {
        isCurrent,
        async checkOpen(db, version) {
            if (createdConnection) {
                if (version !== 0 || await db.getFirstAsync('SELECT 1 FROM sqlite_schema LIMIT 1')) {
                    throw new Error('Reserved file is not an empty fresh database');
                }
                return bound.epoch;
            }
            if (version !== 6) throw new Error('Existing fresh game database must use schema 006');
            await verifyFile(db);
            return undefined;
        },
    });

    try {
        const record = await binding.read();
        if (!record || record.path !== path) throw new Error('Trusted installation binding is missing or mismatched');
        schema = referenceSchema();
        if (record.state === 'new') {
            if (exists(path) || hasSidecars()) throw new Error('SQLite file or sidecar already exists before provisioning');
            bound = { state: 'provisioning', path, epoch: randomBytes(16).toString('hex') };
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
        }, createGameCommandJournal(owner, context), options.metadata);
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
                    reservedPaths.delete(key);
                })().catch(error => { closing = undefined; throw error; });
                return closing;
            },
        });
    } catch (error) {
        shuttingDown = true;
        active = false;
        await owner.close();
        reservedPaths.delete(key);
        throw error;
    }
}

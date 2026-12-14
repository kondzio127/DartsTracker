import { freshGameMigrations, migrations, Migration, migrateDatabase, readSchemaVersion, supportedVersion } from './migrations';
import type { AuthorityContext } from './repositories/authorityState';
import { ReceiptContinuityChangedError, sameReceiptContinuity, scanEpochReceipts, type ReceiptContinuity } from './repositories/receiptEvidence';
import { AffectedRowCountError, runTransaction, TransactionOutcomeUnknownError } from './transactionBoundary';
export { AffectedRowCountError } from './transactionBoundary';

export type SqlValue = string | number | null | Uint8Array;
export type SqlParams = SqlValue[];
export type SqlRow = Record<string, unknown>;
export interface RunResult { changes: number; lastInsertRowId: number }
interface SqlStatement { readonly sql: string; readonly params?: readonly SqlValue[] }
interface UnguardedStatement extends SqlStatement { readonly expectedChanges?: never }
export interface RunRequest extends UnguardedStatement { readonly kind: 'run' }
export interface FirstRequest extends UnguardedStatement { readonly kind: 'first' }
export interface AllRequest extends UnguardedStatement { readonly kind: 'all' }
export interface GuardedRunRequest extends SqlStatement { readonly kind: 'run'; readonly expectedChanges: number }
export type StatementRequest = RunRequest | FirstRequest | AllRequest;
export type TransactionRequest = StatementRequest | GuardedRunRequest;
export type StatementResult<Request extends TransactionRequest, Row = SqlRow> =
    Request extends RunRequest | GuardedRunRequest ? RunResult : Request extends FirstRequest ? Row | null : Row[];
export type BatchResults<Requests extends readonly TransactionRequest[]> = {
    -readonly [Index in keyof Requests]: StatementResult<Requests[Index]>;
};
type QueryResult<Row> = RunResult | Row | null | Row[];
interface QueuedStatement extends SqlStatement {
    readonly kind: TransactionRequest['kind'];
    readonly expectedChanges?: number;
}

/** Validate and snapshot before queueing: callbacks are never invoked or queued. */
function snapshotRequest(request: TransactionRequest, inTransaction: boolean): QueuedStatement {
    if (typeof request === 'function') throw new TypeError('Database callbacks are not supported; pass a statement request');
    if (!request || typeof request !== 'object') throw new TypeError('Expected a SQL statement request');
    const { kind, sql, params: inputParams, expectedChanges } = request;
    if (!['run', 'first', 'all'].includes(kind) || typeof sql !== 'string' || !sql.trim()) {
        throw new TypeError('Expected a run, first or all SQL statement request');
    }
    // Both adapters prepare the first statement. Skip SQLite's leading comments and empty statements.
    const verb = sql.replace(/^(?:[\s;]|--[^\n]*|\/\*[\s\S]*?\*\/)*/, '').match(/^[a-z]+/i)?.[0].toUpperCase();
    if (verb && ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(verb)) {
        throw new TypeError('SQL transaction control is reserved for the database owner');
    }
    if ('expectedChanges' in request) {
        if (!inTransaction || kind !== 'run' || !verb || !['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(verb)) {
            throw new TypeError('expectedChanges requires a direct INSERT, UPDATE, DELETE or REPLACE run in a transaction batch');
        }
        // Expo reports changes after one sqlite3_step, which can stop at a RETURNING row.
        const tokens = sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|\[[^\]]*\]|[a-z_][a-z0-9_$]*/gi);
        if (tokens?.some(token => token.toUpperCase() === 'RETURNING')) {
            throw new TypeError('expectedChanges does not support RETURNING');
        }
        if (typeof expectedChanges !== 'number' || !Number.isSafeInteger(expectedChanges) || expectedChanges < 0) {
            throw new TypeError('expectedChanges must be a nonnegative safe integer');
        }
    }
    if (inputParams !== undefined && !Array.isArray(inputParams)) throw new TypeError('Statement params must be an array');
    const params = Array.from(inputParams ?? [], value => {
        if (value instanceof Uint8Array) return new Uint8Array(value);
        if (value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return value;
        throw new TypeError('SQL parameters must be strings, finite numbers, null or Uint8Array');
    });
    return { kind, sql, params, expectedChanges };
}

/** Internal adapter seam; production callers use database.ts, never the connection. */
export interface DatabaseConnection {
    execAsync(sql: string): Promise<void>;
    runAsync(sql: string, params: SqlParams): Promise<{ changes: number; lastInsertRowId: number }>;
    getFirstAsync<T>(sql: string, params?: SqlParams): Promise<T | null>;
    getAllAsync<T>(sql: string, params?: SqlParams): Promise<T[]>;
    isInTransactionAsync(): Promise<boolean>;
    closeAsync(): Promise<void>;
}

export const BUSY_TIMEOUT_MS = 3000;

export interface FreshCommit {
    readonly commandId: string;
    readonly content: string;
    readonly expectedRevision: number;
}

export interface FreshCommitEvidence {
    arm(command: FreshCommit): Promise<void>;
    confirm(command: FreshCommit): Promise<void>;
}

interface FreshOwnership {
    /** Validate an existing file before configuration, or return the authorized new epoch. */
    checkOpen(db: DatabaseConnection, version: number): Promise<string | undefined>;
    checkCurrent(): Promise<void>;
    evidence?: FreshCommitEvidence;
}

/** One owner per file. No connection or transaction-control methods escape this closure. */
export function createDatabaseOwner(open: () => Promise<DatabaseConnection>, definitions: readonly Migration[] = migrations,
    ownership: 'ordinary' | 'private-historical-staging' | FreshOwnership = 'ordinary') {
    const fresh = typeof ownership === 'object' ? ownership : undefined;
    let initialization: Promise<DatabaseConnection> | undefined;
    let connectionIdentity = {};
    let connectionToClose: DatabaseConnection | undefined;
    let queue: Promise<unknown> = Promise.resolve();

    async function closeQuarantinedConnection(): Promise<void> {
        if (!connectionToClose) return;
        await connectionToClose.closeAsync();
        connectionToClose = undefined;
    }

    function connection(): Promise<DatabaseConnection> {
        if (!initialization) {
            initialization = (async () => {
                // Never execute against a connection whose transaction state is unknown.
                await closeQuarantinedConnection();
                if (!fresh && definitions[5]?.sql === freshGameMigrations[5].sql) {
                    throw new Error('Schema 006 requires fresh ownership');
                }
                const db = await open();
                connectionIdentity = {};
                try {
                    // Inspect first: do not configure or migrate an unsupported newer database.
                    const latest = supportedVersion(definitions);
                    const version = await readSchemaVersion(db);
                    if (version > latest) throw new Error(`Database version ${version} is newer than supported version ${latest}`);
                    const freshEpoch = await fresh?.checkOpen(db, version);
                    if (!fresh && await db.getFirstAsync(
                        "SELECT 1 FROM sqlite_schema WHERE name IN ('game_store_identity','pending_game_command') LIMIT 1")) {
                        throw new Error('Schema 006 requires fresh ownership');
                    }
                    if (ownership === 'ordinary' && await db.getFirstAsync(
                        "SELECT 1 FROM sqlite_schema WHERE name='historical_stage_progress'")) {
                        throw new Error('Private historical stage cannot be opened for gameplay');
                    }
                    if (ownership === 'ordinary' && version === 5 && await db.getFirstAsync(
                        'SELECT 1 FROM historical_archive WHERE NOT EXISTS (SELECT 1 FROM historical_authority) LIMIT 1')) {
                        throw new Error('Unpublished historical archive cannot be opened for gameplay');
                    }
                    if (ownership === 'private-historical-staging') {
                        const empty = version === 0 && !await db.getFirstAsync(
                            "SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1");
                        const unclaimed = version === 5 && latest === 5 && !await db.getFirstAsync(
                            'SELECT 1 FROM historical_authority UNION ALL SELECT 1 FROM historical_import_manifest LIMIT 1');
                        if (!empty && !unclaimed) throw new Error('Historical staging requires a new or unclaimed schema 005 file');
                    }
                    await db.execAsync(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
                    if ((await db.getFirstAsync<{ foreign_keys: number }>('PRAGMA foreign_keys'))?.foreign_keys !== 1) {
                        throw new Error('SQLite foreign keys are not enabled');
                    }
                    if ((await db.getFirstAsync<{ timeout: number }>('PRAGMA busy_timeout'))?.timeout !== BUSY_TIMEOUT_MS) {
                        throw new Error('SQLite busy timeout was not configured');
                    }
                    const journal = await db.getFirstAsync<{ journal_mode: string }>(
                        fresh && freshEpoch === undefined ? 'PRAGMA journal_mode' : 'PRAGMA journal_mode = WAL');
                    if (journal?.journal_mode.toLowerCase() !== 'wal') throw new Error('SQLite WAL mode is not enabled');
                    if (fresh) {
                        await db.execAsync('PRAGMA synchronous = FULL; PRAGMA recursive_triggers = ON;');
                        if ((await db.getFirstAsync<{ synchronous: number }>('PRAGMA synchronous'))?.synchronous !== 2 ||
                            (await db.getFirstAsync<{ recursive_triggers: number }>('PRAGMA recursive_triggers'))?.recursive_triggers !== 1) {
                            throw new Error('Fresh SQLite durability settings were not configured');
                        }
                    }
                    await migrateDatabase(db, definitions, freshEpoch);
                    return db;
                } catch (error) {
                    connectionToClose = db;
                    await closeQuarantinedConnection().catch(() => undefined);
                    throw error;
                }
            })().catch(error => { initialization = undefined; throw error; });
        }
        return initialization;
    }

    async function handleTransactionError(db: DatabaseConnection, error: unknown): Promise<never> {
        if (error instanceof TransactionOutcomeUnknownError) {
            connectionToClose = db;
            initialization = undefined;
            await closeQuarantinedConnection().catch(() => undefined);
        }
        throw error;
    }

    function enqueue<T>(task: () => Promise<T>): Promise<T> {
        const result = queue.then(task);
        queue = result.catch(() => undefined);
        return result;
    }

    async function execute<Row>(db: DatabaseConnection, request: QueuedStatement, index: number): Promise<QueryResult<Row>> {
        const params = Array.from(request.params ?? []);
        switch (request.kind) {
            case 'run': {
                const result = await db.runAsync(request.sql, params);
                if (request.expectedChanges !== undefined && result.changes !== request.expectedChanges) {
                    throw new AffectedRowCountError(index, request.expectedChanges, result.changes);
                }
                return result;
            }
            case 'first': return db.getFirstAsync<Row>(request.sql, params);
            case 'all': return db.getAllAsync<Row>(request.sql, params);
        }
    }

    function query(request: RunRequest): Promise<RunResult>;
    function query<Row = SqlRow>(request: FirstRequest): Promise<Row | null>;
    function query<Row = SqlRow>(request: AllRequest): Promise<Row[]>;
    function query<Row = SqlRow>(request: StatementRequest): Promise<QueryResult<Row>>;
    function query<Row = SqlRow>(request: StatementRequest): Promise<QueryResult<Row>> {
        const statement = snapshotRequest(request, false);
        return enqueue(async () => {
            if (fresh) await fresh.checkCurrent();
            return execute<Row>(await connection(), statement, 0);
        });
    }

    function transaction<const Requests extends readonly TransactionRequest[]>(requests: Requests): Promise<BatchResults<Requests>> {
        if (typeof requests === 'function') throw new TypeError('Database callbacks are not supported; pass an array of statement requests');
        if (!Array.isArray(requests)) throw new TypeError('Transaction requires an array of statement requests');
        // Validate the entire batch before opening a connection or starting a transaction.
        const statements = Array.from(requests, request => snapshotRequest(request, true));
        return enqueue(async () => {
            if (fresh) await fresh.checkCurrent();
            const db = await connection();
            const results: QueryResult<SqlRow>[] = [];
            try {
                await runTransaction(db, async () => {
                    for (const [index, statement] of statements.entries()) {
                        results.push(await execute<SqlRow>(db, statement, index));
                    }
                    if (fresh && statements.some(statement => statement.kind === 'run')) await fresh.checkCurrent();
                });
            } catch (error) {
                await handleTransactionError(db, error);
            }
            // Each result has the same index and kind as its validated request.
            return results as BatchResults<Requests>;
        });
    }

    async function continuity(db: DatabaseConnection): Promise<ReceiptContinuity> {
        const row = await db.getFirstAsync<{ data_version: number; schema_version: number; total_changes: number }>(
            `SELECT data_version, schema_version, total_changes() AS total_changes
            FROM pragma_data_version CROSS JOIN pragma_schema_version`);
        if (!row || !Number.isSafeInteger(row.data_version) || !Number.isSafeInteger(row.schema_version) || !Number.isSafeInteger(row.total_changes)) {
            throw new Error('Unreadable SQLite writer continuity');
        }
        return Object.freeze({ connection: connectionIdentity, dataVersion: row.data_version,
            schemaCookie: row.schema_version, totalChanges: row.total_changes });
    }

    /** These fixed operations share the owner queue and expose no connection or callbacks. */
    function receiptContinuity() {
        return enqueue(async () => {
            if (fresh) await fresh.checkCurrent();
            return continuity(await connection());
        });
    }

    function commitImportedCommand(expected: ReceiptContinuity, requests: readonly GuardedRunRequest[], command?: FreshCommit) {
        const [lease, ...statements] = Array.from(requests, request => snapshotRequest(request, true));
        if (lease?.expectedChanges !== 1) throw new TypeError('An imported command requires a one-row lease guard');
        return enqueue(async () => {
            const db = await connection();
            let committed: ReceiptContinuity | undefined;
            let evidenceStarted = false;
            try {
                // A concurrent writer can no longer modify the database between the continuity check and the commit.
                await runTransaction(db, async () => {
                    if (fresh) await fresh.checkCurrent();
                    const current = await continuity(db);
                    await execute(db, lease, 0);
                    if (!sameReceiptContinuity(expected, current)) throw new ReceiptContinuityChangedError();
                    for (const [index, statement] of statements.entries()) await execute(db, statement, index + 1);
                    if (fresh) await fresh.checkCurrent();
                    committed = await continuity(db);
                    if (fresh?.evidence) {
                        if (!command) throw new Error('Fresh command has no revision evidence');
                        evidenceStarted = true;
                        await fresh.evidence.arm(command);
                        await fresh.checkCurrent();
                    }
                }, 'immediate');
                if (fresh?.evidence && command) await fresh.evidence.confirm(command);
            } catch (error) {
                const failure = evidenceStarted && !(error instanceof TransactionOutcomeUnknownError)
                    ? new TransactionOutcomeUnknownError('commit', error) : error;
                await handleTransactionError(db, failure);
            }
            if (!committed) throw new Error('SQLite command returned no continuity evidence');
            return committed;
        });
    }

    function verifyImportedReceipts(context: Extract<AuthorityContext, { kind: 'imported' | 'fresh' }>) {
        return enqueue(async () => {
            if (fresh) await fresh.checkCurrent();
            const db = await connection();
            let verified: Awaited<ReturnType<typeof scanEpochReceipts>> | undefined;
            try {
                await runTransaction(db, async () => { verified = await scanEpochReceipts(db, context); });
            } catch (error) {
                await handleTransactionError(db, error);
            }
            if (!verified) throw new Error('Receipt verification returned no result');
            return verified;
        });
    }

    return {
        verifyImportedReceipts,
        receiptContinuity,
        commitImportedCommand,
        initialize: (): Promise<void> => enqueue(async () => { await connection(); }),
        close: (): Promise<void> => enqueue(async () => {
            if (initialization) connectionToClose = await initialization;
            initialization = undefined;
            await closeQuarantinedConnection();
        }),
        query,
        transaction,
    };
}

import { requireNativeModule } from 'expo';
import { SQLiteDatabase } from 'expo-sqlite';
import type { DatabaseConnection, SqlParams } from '../src/database/databaseOwner';
import { openNativeFreshGameDatabase, type NativeOpenMode } from '../src/database/nativeFreshGameRuntime';
import { checkWalHeader } from '../src/database/sqliteWalHeader';

type NativeSQLite = {
    dartsHarnessOpenModes?: () => number;
    NativeDatabase: new (path: string, options: object) => SQLiteDatabase['nativeDatabase'];
};

type Reservation = { token: string; path: string; file: string; idPrefix: string };
type Witness = { stamp: string; wal: boolean; walSize: number; header: string };
export type Fixture = 'snapshot' | 'restore' | 'missing' | 'corrupt' | 'mismatch' | 'sidecar' | 'record-missing';
type NativeOwnership = {
    acquire(scenario: string, enroll: boolean): Promise<Reservation>;
    newEpoch(): Promise<string>;
    readRecord(token: string): Promise<string | null>;
    replaceRecord(token: string, expected: string, next: string): Promise<boolean>;
    requireVacant(token: string): Promise<void>;
    createEmpty(token: string): Promise<void>;
    witness(token: string): Promise<Witness>;
    revoke(token: string): Promise<void>;
    release(token: string): Promise<void>;
    fixture(token: string, action: Fixture): Promise<void>;
};

export const phases = ['provision', 'initialization', 'prepare', 'intent', 'gameplay', 'floor', 'seal', 'cleanup'] as const;
export type Phase = typeof phases[number];
export type Fault = { phase: Phase; action: 'hold' | 'lose' | 'revoke'; reached(phase: Phase): void };

function modules() {
    const sqlite = requireNativeModule<NativeSQLite>('ExpoSQLite');
    if (sqlite.dartsHarnessOpenModes?.() !== 1) throw new Error('The installed Expo SQLite host lacks the verified harness open modes');
    return { sqlite, ownership: requireNativeModule<NativeOwnership>('DartsHarnessOwnership') };
}

function statementPhase(sql: string): Phase | undefined {
    if (/^INSERT INTO game_store_identity\b/.test(sql)) return 'initialization';
    if (/^INSERT INTO pending_game_command\b/.test(sql)) return 'prepare';
    if (/^INSERT INTO command_receipts\b/.test(sql)) return 'gameplay';
    if (/^UPDATE pending_game_command SET sealed_receipt_id\b/.test(sql)) return 'seal';
    if (/^DELETE FROM pending_game_command\b/.test(sql)) return 'cleanup';
}

export async function openHarness(scenario: string, enroll: boolean, consumeFault: (phase: Phase) => Fault | undefined) {
    if (!__DEV__) throw new Error('The native SQLite harness requires a development build');
    const { sqlite, ownership } = modules();
    const lease = await ownership.acquire(scenario, enroll);
    const { token } = lease;
    let serial = 0;
    let unconfirmedClose = false;

    async function interrupt(phase: Phase) {
        const fault = consumeFault(phase);
        if (!fault) return;
        if (fault.action === 'revoke') await ownership.revoke(token);
        fault.reached(phase);
        if (fault.action === 'hold') await new Promise<void>(() => undefined);
        if (fault.action === 'lose') throw new Error('Interrupted after durable ' + phase);
    }

    async function connect(mode: NativeOpenMode): Promise<DatabaseConnection> {
        const path = mode === 'memory' ? ':memory:' : lease.file;
        const dartsHarnessMode = { memory: 'normal', 'read-only': 'readonly', immutable: 'immutable', 'existing-writer': 'writer' }[mode];
        const options = { useNewConnection: true, finalizeUnusedStatementsBeforeClosing: true, dartsHarnessMode };
        const native = new sqlite.NativeDatabase(path, options);
        try { await native.initAsync(); }
        catch (error) {
            try { await native.closeAsync(); }
            catch { unconfirmedClose = true; }
            throw error;
        }
        const db = new SQLiteDatabase(path, options, native);
        let phase: Phase | undefined;
        return {
            async execAsync(sql) {
                if (sql.startsWith('BEGIN')) phase = undefined;
                await db.execAsync(sql);
                if (sql === 'COMMIT' && phase) await interrupt(phase);
            },
            async runAsync(sql, params) {
                const result = await db.runAsync(sql, params);
                phase = statementPhase(sql) ?? phase;
                return result;
            },
            getFirstAsync: <T>(sql: string, params: SqlParams = []) => db.getFirstAsync<T>(sql, params),
            getAllAsync: <T>(sql: string, params: SqlParams = []) => db.getAllAsync<T>(sql, params),
            isInTransactionAsync: () => db.isInTransactionAsync(),
            closeAsync: () => db.closeAsync(),
        };
    }

    const runtime = await openNativeFreshGameDatabase({
        path: lease.path,
        readRecord: () => ownership.readRecord(token),
        async replaceRecord(expected, next) {
            const result = await ownership.replaceRecord(token, expected, next);
            if (result) {
                const state = JSON.parse(next);
                if (state.state === 'provisioning') await interrupt('provision');
                else if (state.intent) await interrupt('intent');
                else if (JSON.parse(expected).intent) await interrupt('floor');
            }
            return result;
        },
        requireVacant: () => ownership.requireVacant(token),
        createEmpty: () => ownership.createEmpty(token),
        async witness() {
            const proof = await ownership.witness(token);
            if (proof.walSize > 0) {
                if (!/^[0-9a-f]{64}$/.test(proof.header)) throw new Error('Invalid SQLite WAL header bytes');
                checkWalHeader(Uint8Array.from(proof.header.match(/../g)!, octet => Number.parseInt(octet, 16)));
            }
            return proof;
        },
        async release() {
            if (unconfirmedClose) throw new Error('Native connection close is unresolved. Restart the app process.');
            await ownership.release(token);
        },
    }, {
        connect, newEpoch: () => ownership.newEpoch(),
        metadata: { id: () => lease.idPrefix + '-' + ++serial, now: () => new Date().toISOString() },
    });
    return { ...runtime, revoke: () => ownership.revoke(token) };
}

export async function modifyFixture(scenario: string, action: Fixture) {
    if (!__DEV__) throw new Error('The native SQLite harness requires a development build');
    const { ownership } = modules();
    const { token } = await ownership.acquire(scenario, false);
    try { await ownership.fixture(token, action); }
    finally { await ownership.release(token); }
}

export async function probeTransport() {
    if (!__DEV__) throw new Error('The native SQLite harness requires a development build');
    const { sqlite } = modules();
    const options = { useNewConnection: true };
    const native = new sqlite.NativeDatabase(':memory:', options);
    const db = new SQLiteDatabase(':memory:', options, native);
    try {
        await native.initAsync();
        const version = await db.getFirstAsync<{ version: string }>('SELECT sqlite_version() AS version');
        await db.execAsync('PRAGMA foreign_keys=ON; CREATE TABLE p(id INT PRIMARY KEY); CREATE TABLE c(id INT REFERENCES p, body TEXT, b BLOB)');
        const fk = await db.getFirstAsync<{ foreign_keys: number }>('PRAGMA foreign_keys');
        if (fk?.foreign_keys !== 1) throw new Error('SQLite foreign keys are off');
        await db.runAsync('INSERT INTO p VALUES (1)');
        let refused = false;
        try { await db.runAsync('INSERT INTO c(id) VALUES (2)'); }
        catch { refused = true; }
        if (!refused || await db.isInTransactionAsync()) throw new Error('Foreign key failure did not settle');
        const string = 'Darts café 🎯 結果';
        const bytes = new Uint8Array([0, 128, 255]);
        await db.execAsync('BEGIN IMMEDIATE');
        const inserted = await db.runAsync('INSERT INTO c VALUES (?, ?, ?)', [1, string, bytes]);
        if (inserted.changes !== 1 || !await db.isInTransactionAsync()) throw new Error('Incorrect native insert or transaction state');
        await db.execAsync('COMMIT');
        await db.execAsync('BEGIN');
        const zero = await db.runAsync('UPDATE c SET id=2 WHERE id=100');
        await db.runAsync('DELETE FROM c WHERE id=1');
        await db.execAsync('ROLLBACK');
        const row = await db.getFirstAsync<{ body: string; b: Uint8Array }>('SELECT body,b FROM c');
        if (zero.changes !== 0 || row?.body !== string || !(row.b instanceof Uint8Array) ||
            row.b.length !== bytes.length || !row.b.every((octet, index) => octet === bytes[index]) || await db.isInTransactionAsync()) {
            throw new Error('Native rollback or BLOB/Unicode round trip failed');
        }
        return version?.version ?? 'unknown';
    } finally { await db.closeAsync(); }
}

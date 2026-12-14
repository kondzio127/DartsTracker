/// <reference types="node" />
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { DatabaseConnection, SqlParams } from './databaseOwner';
import { openFreshRuntime, type InstallationBinding } from './freshGameRuntime';
import { checkWalHeader } from './sqliteWalHeader';
export type { InstallationBinding, InstallationRecord } from './freshGameRuntime';

const reservedPaths = new Set<string>();

function desktopConnection(uri: string, readOnly = false): DatabaseConnection {
    const db = new DatabaseSync(uri, { allowExtension: false, readOnly });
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

function inspectSidecars(path: string) {
    const wal = exists(path + '-wal');
    const shm = exists(path + '-shm');
    if (exists(path + '-journal') || (shm && !wal) ||
        [wal, shm].some(file => file && (!file.isFile() || file.nlink !== 1))) {
        throw new Error('Unexpected SQLite sidecar layout');
    }
    if (!wal?.size) return Boolean(wal);
    const header = Buffer.alloc(32);
    const descriptor = openSync(path + '-wal', 'r');
    try {
        const length = readSync(descriptor, header, 0, header.length, 0);
        checkWalHeader(header.subarray(0, length));
    } finally { closeSync(descriptor); }
    return true;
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

    const hasSidecars = () => ['-wal', '-shm', '-journal'].some(suffix => exists(path + suffix));
    function requireFile() {
        const file = exists(path);
        if (!file?.isFile() || file.nlink !== 1) throw new Error('Fresh database is missing or has an unsupported file identity');
        return file;
    }
    function openWriter() {
        const uri = pathToFileURL(path);
        uri.searchParams.set('mode', 'rw');
        return (options.connect ?? desktopConnection)(uri.href);
    }
    return openFreshRuntime({
        path, binding: options.binding, newEpoch: () => randomBytes(16).toString('hex'),
        requireVacant() {
            if (exists(path) || hasSidecars()) throw new Error('SQLite file or sidecar already exists before provisioning');
        },
        createReservedFile() {
            if (hasSidecars()) throw new Error('Unexpected SQLite sidecars at provisioning');
            closeSync(openSync(path, 'wx', 0o600));
            requireFile();
            return openWriter();
        },
        async openExisting(prove) {
            const file = requireFile();
            const hasWal = inspectSidecars(path);
            const probeUri = pathToFileURL(path);
            probeUri.searchParams.set('mode', 'ro');
            if (!hasWal) probeUri.searchParams.set('immutable', '1');
            const probe = desktopConnection(probeUri.href, true);
            try { await prove(probe); }
            finally { await probe.closeAsync(); }
            const after = requireFile();
            if (after.dev !== file.dev || after.ino !== file.ino || after.size !== file.size || after.mtimeMs !== file.mtimeMs) {
                throw new Error('Fresh database file changed during identity verification');
            }
            return openWriter();
        },
        openScratch: () => desktopConnection(':memory:'),
        release: () => { reservedPaths.delete(key); },
    }, options.metadata);
}

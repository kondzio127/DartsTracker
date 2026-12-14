/// <reference types="node" />
import { createHash } from 'node:crypto';
import { openSync, closeSync, fstatSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { historicalMigrations } from '../migrations';

export class Refusal extends Error {
    constructor(readonly code: string, readonly node?: number) { super(code); }
}
export function requireProof(condition: unknown, reason: string, node?: number): asserts condition {
    if (!condition) throw new Refusal(reason, node);
}
export type Row = Record<string, SQLOutputValue>;
export const sourceKey = 'darts-tracker-store-v1';
export function length64(n: number) {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(n));
    return bytes;
}

// From the four SQL definitions in the independent staging review, without the SQL terminator.
const reservationDefinitions = new Map(Object.entries({
    historical_stage_progress: 'e0be6ea0676e6086ebe6c5ee8f4f562990e5d8ae6e97fef294cbde6c0d452ecd',
    historical_stage_reserve_once: '2cd345d77202cd23e2d43b6eecfce9e679aa64020a79e5039c4df47710f6b877',
    historical_stage_guard_progress: 'e412c8e66bbab7c591dddfbd03af05eaade6d0cd799156b989c7bd2615e3f1a5',
    historical_stage_retain_progress: 'd1d1a62ab8eb73859eba211c96bbdde49dc673d86256e5c1218b42ad20bac81d',
}));
const schemaSql = 'SELECT name,type,tbl_name,sql FROM sqlite_schema ORDER BY name LIMIT 512';
function referenceSchema() {
    const scratch = new DatabaseSync(':memory:');
    try {
        for (const migration of historicalMigrations) scratch.exec(migration.sql);
        return scratch.prepare(schemaSql).all();
    } finally { scratch.close(); }
}
const schema = referenceSchema();
export function inspectSchema(db: DatabaseSync) {
    requireProof(db.prepare('PRAGMA user_version').get()?.user_version === 5 &&
        db.prepare('PRAGMA encoding').get()?.encoding === 'UTF-8', 'schema-version');
    const objects = db.prepare(schemaSql).all();
    requireProof(objects.length === schema.length + 4, 'schema-objects');
    const rest = objects.filter(r => !reservationDefinitions.has(String(r.name)));
    requireProof(JSON.stringify(rest) === JSON.stringify(schema), 'schema-definition');
    for (const [name, expected] of reservationDefinitions) {
        const entry = objects.find(r => r.name === name);
        requireProof(entry?.tbl_name === 'historical_stage_progress' && typeof entry.sql === 'string' &&
            createHash('sha256').update(entry.sql.replace(/\r\n/g, '\n')).digest('hex') === expected, 'reservation-definition');
    }
    inspectUnpublished(db);
    requireProof(db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check === 'ok', 'integrity');
    requireProof(!db.prepare('PRAGMA foreign_key_check').get(), 'foreign-key');
}
export function inspectUnpublished(db: Pick<DatabaseSync, 'prepare'>) {
    for (const table of ['historical_import_manifest', 'historical_authority', 'command_receipts']) {
        requireProof(!db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get(), 'unexpected-' + table);
    }
}

export interface Identity {
    archiveId: string;
    sourceFenceEpoch: string;
    sourceKey: string;
    authorityEpoch: string;
    reconciliationId: string;
    sourceDigest?: string;
    stageDigest?: string;
    schemaVersion: number;
    codecVersion: number;
    mappingVersion: number;
    importerVersion: number;
    framingVersion: number;
}
export function validateIdentity(id: Identity) {
    for (const value of [id.archiveId, id.sourceFenceEpoch, id.authorityEpoch, id.reconciliationId]) {
        requireProof(typeof value === 'string' && value.length === 32 && /^[0-9a-f]+$/.test(value), 'expected-identity');
    }
    for (const value of [id.sourceDigest, id.stageDigest]) if (value !== undefined) {
        requireProof(typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value), 'expected-digest');
    }
    requireProof(id.sourceKey === sourceKey && id.schemaVersion === 5 && id.codecVersion === 1 &&
        (id.mappingVersion === 2 || id.mappingVersion === 3) && id.importerVersion === id.mappingVersion &&
        id.framingVersion === 1, 'expected-version');
}

function headerRows(db: DatabaseSync, table: 'historical_archive' | 'historical_stage_progress') {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all();
    const tooLong = columns.filter(c => c.type === 'TEXT').map(c => 'length(CAST(' + c.name + ' AS BLOB)) > 32');
    requireProof(!db.prepare('SELECT 1 FROM ' + table + ' WHERE ' + tooLong.join(' OR ') + ' LIMIT 1').get(), 'header-transport');
    const projection = columns.flatMap(c => [String(c.name), 'typeof(' + c.name + ') AS type_' + c.name,
    ...(c.type === 'TEXT' ? ['hex(' + c.name + ') AS hex_' + c.name] : [])]);
    const rows = db.prepare('SELECT ' + projection.join(',') + ' FROM ' + table + ' LIMIT 2').all();
    for (const r of rows) for (const c of columns) {
        const name = String(c.name);
        const value = r[name];
        const storage = r['type_' + name];
        if (value === null && name === 'candidate_digest') continue;
        requireProof(storage === String(c.type).toLowerCase() &&
            (c.type !== 'INTEGER' || Number.isSafeInteger(value)) &&
            (c.type !== 'TEXT' || typeof value === 'string' && !value.includes('\0') &&
                Buffer.from(value, 'utf8').toString('hex').toUpperCase() === r['hex_' + name]), 'header-transport');
    }
    return rows;
}
export function archive(db: DatabaseSync, id: Identity) {
    const rows = headerRows(db, 'historical_archive');
    const head = rows[0];
    requireProof(rows.length === 1 && head.archive_id === id.archiveId && head.source_fence_epoch === id.sourceFenceEpoch &&
        head.codec_version === 1 && head.source_key === sourceKey, 'capture-identity');
    const units = head.code_units;
    requireProof(typeof units === 'number' && Number.isSafeInteger(units) && units >= 0 && units <= 16777216 &&
        (head.present === 1 || (head.present === 0 && units === 0)), 'capture-header');
    const present = head.present === 1;
    const hash = createHash('sha256').update('DartsTracker/source/1\0', 'ascii')
        .update(length64(sourceKey.length)).update(sourceKey, 'utf16le').update(Buffer.of(Number(present))).update(length64(units));
    let bytes = 0;
    let chunks = 0;
    const decoded: string[] = [];
    for (const row of db.prepare('SELECT * FROM historical_archive_chunk ORDER BY archive_id,chunk_index LIMIT 513').iterate()) {
        requireProof(row.archive_id === id.archiveId && row.chunk_index === chunks && row.payload instanceof Uint8Array &&
            bytes < units * 2 && row.payload.length === Math.min(65536, units * 2 - bytes), 'source-chunk');
        const payload = Buffer.from(row.payload);
        const part = payload.toString('utf16le');
        requireProof(Buffer.from(part, 'utf16le').equals(payload), 'source-transport');
        hash.update(payload);
        decoded.push(part);
        bytes += payload.length;
        chunks++;
    }
    const digest = hash.digest('hex');
    requireProof(bytes === units * 2 && head.source_digest instanceof Uint8Array &&
        Buffer.from(head.source_digest).toString('hex') === digest && (!id.sourceDigest || digest === id.sourceDigest), 'source-digest');
    return { digest, text: present ? decoded.join('') : null, chunks, units };
}

const covered = ('players x01_matches x01_match_players game_revision command_receipts x01_legs x01_visits x01_visit_darts ' +
    'x01_workspace x01_workspace_scores x01_workspace_darts classic_sessions classic_results classic_workspace classic_workspace_players ' +
    'classic_undo practice_format practice_sessions practice_participants practice_attempts practice_workspace historical_source_node ' +
    'historical_item historical_binding historical_field_decision game_history_order classic_winning_undo').split(' ');

export function digestRows(db: DatabaseSync, check: (table: string, row: Row) => void, signal?: AbortSignal) {
    const hash = createHash('sha256').update('DartsTracker/stage/1\0', 'ascii');
    const frame = (data: unknown) => {
        const bytes = Buffer.from(JSON.stringify(data), 'utf16le');
        hash.update(length64(bytes.length)).update(bytes);
    };
    const counts: Record<string, number> = {};
    for (const table of covered) {
        const info = db.prepare('PRAGMA table_info(' + table + ')').all();
        const names = info.map(c => String(c.name));
        const byKey = info.filter(c => c.pk).sort((a, b) => Number(a.pk) - Number(b.pk)).map(c => c.name);
        const count = db.prepare('SELECT count(*) n FROM ' + table).get()?.n;
        requireProof(typeof count === 'number' && count <= (table === 'historical_field_decision' ? 500000 : 250000), 'table-budget');
        counts[table] = count;
        frame([table, names, count]);
        const selections = info.flatMap(c => {
            const name = String(c.name);
            // A single value cannot exceed the approved staging batch's byte budget.
            // Keep a malformed oversized value on the SQLite side of the driver boundary.
            const bounded = 'CASE WHEN length(CAST(' + name + ' AS BLOB)) <= 1048576 THEN ' + name + ' END';
            const select = [(c.type === 'INTEGER' ? name : bounded + ' AS ' + name), 'typeof(' + name + ') AS type_' + name];
            if (c.type === 'TEXT') select.push('CAST(' + bounded + ' AS BLOB) AS raw_' + name);
            return select;
        });
        // iterate() steps one row at a time inside the same SQLite read transaction.
        let seen = 0;
        for (const row of db.prepare('SELECT ' + selections.join(',') + ' FROM ' + table + ' ORDER BY ' + byKey.join(',')).iterate()) {
            if ((seen++ & 255) === 0) requireProof(!signal?.aborted, 'interrupted');
            const values = info.map(c => {
                const name = String(c.name);
                const value = row[name];
                const storage = row['type_' + name];
                if (storage === 'null' && value === null && !c.notnull && !c.pk) return null;
                requireProof(storage === String(c.type).toLowerCase(), 'storage-' + table + '.' + name);
                if (c.type === 'INTEGER' && typeof value === 'number' && Number.isSafeInteger(value)) return value;
                if (c.type === 'BLOB' && value instanceof Uint8Array) return ['blob', Buffer.from(value).toString('hex')];
                const raw = row['raw_' + name];
                requireProof(c.type === 'TEXT' && typeof value === 'string' && !value.includes('\0') &&
                    raw instanceof Uint8Array && Buffer.from(value, 'utf8').equals(raw), 'storage-' + table + '.' + name);
                return value;
            });
            frame(values);
            check(table, row);
        }
        requireProof(seen === count, 'row-count');
    }
    return { digest: hash.digest('hex'), counts };
}

export function seal(db: DatabaseSync, id: Identity, source: string, stage: string, cursor: number) {
    const rows = headerRows(db, 'historical_stage_progress');
    const r = rows[0];
    requireProof(rows.length === 1 && r.id === 1 && r.archive_id === id.archiveId && r.fence_epoch === id.sourceFenceEpoch &&
        r.codec === 1 && r.mapping === id.mappingVersion && r.importer === id.importerVersion && r.source_digest instanceof Uint8Array &&
        Buffer.from(r.source_digest).toString('hex') === source, 'reservation-identity');
    requireProof(r.candidate_digest instanceof Uint8Array && Buffer.from(r.candidate_digest).toString('hex') === stage, 'candidate-seal');
    requireProof(r.cursor === cursor, 'final-cursor');
}

function version(db: DatabaseSync) {
    const value = db.prepare('PRAGMA data_version').get()?.data_version;
    requireProof(typeof value === 'number' && Number.isSafeInteger(value), 'data-version');
    return value;
}
/** Caller owns a quiescent desktop path. A second connection witnesses intervening commits across reopen. */
async function readSnapshot<T>(path: string, reserved: { dev: bigint; ino: bigint }, read: (db: DatabaseSync, reopen: boolean) => Promise<T>,
    checkOwner: () => void) {
    checkOwner();
    const fd = openSync(path, 'r');
    try {
        const identity = fstatSync(fd, { bigint: true });
        requireProof(identity.dev === reserved.dev && identity.ino === reserved.ino, 'file-changed');
        const sameFile = () => {
            const now = statSync(path, { bigint: true });
            requireProof(identity.dev === now.dev && identity.ino === now.ino && identity.size === now.size &&
                identity.mtimeNs === now.mtimeNs && identity.ino !== 0n, 'file-changed');
        };
        const open = () => new DatabaseSync(path, { readOnly: true, allowExtension: false });
        const witness = open();
        try {
            const before = version(witness);
            for (const reopen of [false, true]) {
                checkOwner();
                sameFile();
                const db = open();
                try {
                    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
                    const result = await read(db, reopen);
                    db.exec('ROLLBACK');
                    checkOwner();
                    requireProof(before === version(witness), 'concurrent-write');
                    sameFile();
                    if (reopen) return result;
                } finally { db.close(); }
            }
            throw new Refusal('reopen');
        } finally { witness.close(); }
    } finally { closeSync(fd); }
}

type SnapshotReader = <T>(epoch: string, inspect: (db: DatabaseSync, reopen: boolean) => Promise<T>, signal?: AbortSignal) => Promise<T>;
const snapshotReaders = new WeakMap<ReturnType<typeof createVerificationOwner>, SnapshotReader>();

export function readOwnedSnapshot<T>(owner: ReturnType<typeof createVerificationOwner>, epoch: string,
    inspect: (db: DatabaseSync, reopen: boolean) => Promise<T>, signal?: AbortSignal) {
    const read = snapshotReaders.get(owner);
    requireProof(read, 'owner-invalid');
    return read(epoch, inspect, signal);
}

/** Construct under the harness's exclusive file reservation, with its separately held epoch. */
export function createVerificationOwner(path: string, authorityEpoch: string) {
    path = resolve(path);
    const reserved = statSync(path, { bigint: true });
    requireProof(reserved.isFile() && reserved.ino !== 0n, 'file-identity');
    requireProof(/^[a-f0-9]{32}$/.test(authorityEpoch) && authorityEpoch.length === 32, 'owner-epoch');
    let busy = false;
    let disposed = false;
    const owner = Object.freeze({ dispose() { disposed = true; } });
    snapshotReaders.set(owner, async (expectedEpoch, inspect, signal) => {
        const check = () => {
            requireProof(!disposed, 'owner-disposed');
            requireProof(!signal?.aborted, 'interrupted');
        };
        check();
        requireProof(!busy, 'owner-busy');
        requireProof(expectedEpoch === authorityEpoch, 'owner-epoch');
        busy = true;
        try { return await readSnapshot(path, reserved, inspect, check); }
        finally { busy = false; }
    });
    return owner;
}

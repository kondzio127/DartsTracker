import { createDatabaseOwner, type DatabaseConnection, type GuardedRunRequest, type SqlValue } from '../databaseOwner';
import { createApplicationReads } from '../applicationReads';
import { historicalMigrations } from '../migrations';
import { mapHistoricalSource } from './mapping';
import { importerVersion, MappingLimitError, mappingVersion, row, type Mapping, type StageRow } from './mappingEvidence';
import { captureSource, codecVersion, hex, openCapture, sameBytes, sourceKey,
    type CaptureIdentity, type CreateSha256, type SourceCapture, type SyntheticSourceReader } from './sourceCapture';
import { indexSource, SourceIndexError, type SourceIndex } from './sourceIndex';
import { captureTables, defaultRows, primaryKey, readTable, stageDigest, stageTables, tableDefinitions } from './stageDigest';

const progressTable = 'historical_stage_progress';
const maxRows = 500;
const maxBatchBytes = 1024 * 1024;
const maxBinds = 900;
const privateSchema = `CREATE TABLE ${progressTable} (
    id INTEGER PRIMARY KEY CHECK (id=1),
    archive_id TEXT NOT NULL,
    fence_epoch TEXT NOT NULL,
    source_digest BLOB NOT NULL CHECK(typeof(source_digest)='blob' AND length(source_digest)=32),
    codec INTEGER NOT NULL,
    mapping INTEGER NOT NULL,
    importer INTEGER NOT NULL,
    cursor INTEGER NOT NULL CHECK(typeof(cursor)='integer' AND cursor>=0),
    candidate_digest BLOB CHECK(candidate_digest IS NULL OR (typeof(candidate_digest)='blob' AND length(candidate_digest)=32))
)`;
const progressSchema = [
    [progressTable, privateSchema],
    ['historical_stage_reserve_once', `CREATE TRIGGER historical_stage_reserve_once BEFORE INSERT ON ${progressTable}
WHEN EXISTS (SELECT 1 FROM ${progressTable})
BEGIN SELECT RAISE(ABORT, 'Historical stage already reserved'); END`],
    ['historical_stage_guard_progress', `CREATE TRIGGER historical_stage_guard_progress BEFORE UPDATE ON ${progressTable}
WHEN OLD.candidate_digest IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.archive_id IS NOT OLD.archive_id
    OR NEW.fence_epoch IS NOT OLD.fence_epoch OR NEW.source_digest IS NOT OLD.source_digest
    OR NEW.codec IS NOT OLD.codec OR NEW.mapping IS NOT OLD.mapping OR NEW.importer IS NOT OLD.importer
    OR NOT ((NEW.cursor > OLD.cursor AND NEW.candidate_digest IS NULL)
        OR (NEW.cursor = OLD.cursor AND NEW.candidate_digest IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'Invalid historical stage progress transition'); END`],
    ['historical_stage_retain_progress', `CREATE TRIGGER historical_stage_retain_progress BEFORE DELETE ON ${progressTable}
BEGIN SELECT RAISE(ABORT, 'Historical stage reservation cannot be deleted'); END`],
] as const;

type Database = ReturnType<typeof createDatabaseOwner>;
interface StagingEnvironment {
    /** Opens the same dedicated file each time. The caller holds exclusive private access to that file. */
    open(): Promise<DatabaseConnection>;
    createSha256: CreateSha256;
    /** The caller checks free space on the staging volume, including WAL and verification overhead. */
    preflight(estimatedBytes: number): void | Promise<void>;
    yieldBetweenBatches?(): Promise<void>;
}

interface StageOptions {
    signal?: AbortSignal;
}

const guard = (sql: string, ...params: SqlValue[]): GuardedRunRequest => ({ kind: 'run', sql, params, expectedChanges: 1 });
const unpublished = 'NOT EXISTS (SELECT 1 FROM historical_import_manifest) AND NOT EXISTS (SELECT 1 FROM historical_authority)';
const pristine = [unpublished, ...[...stageTables, ...captureTables].filter(table =>
    !defaultRows.some(([name]) => name === table.name)).map(({ name }) => 'NOT EXISTS (SELECT 1 FROM ' + name + ')'),
    '(SELECT count(*) FROM game_revision WHERE id=1 AND revision=0)=1',
    '(SELECT count(*) FROM practice_format WHERE id=1 AND payload_version=1)=1',
    '(SELECT count(*) FROM game_history_order WHERE last_position=0 AND domain IN (\'classic\',\'standard\'))=2',
].join(' AND ');

function valuesEqual(a: readonly SqlValue[], b: readonly SqlValue[]) {
    return a.length === b.length && a.every((value, i) => value instanceof Uint8Array
        ? b[i] instanceof Uint8Array && sameBytes(value, b[i] as Uint8Array) : value === b[i]);
}

function updateStatement(entry: StageRow) {
    const { table, values } = entry;
    if (table === 'practice_sessions#status') return guard(
        "UPDATE practice_sessions SET status=?,ended_at=?,winner_player_id=?,history_position=? WHERE id=? AND status='active'", ...values);
    if (table === 'game_revision#baseline') return guard('UPDATE game_revision SET revision=? WHERE id=1 AND revision=0', ...values);
    if (table === 'practice_format#version') return guard('UPDATE practice_format SET payload_version=? WHERE id=1 AND payload_version=1', ...values);
    if (table === 'game_history_order#position') return guard('UPDATE game_history_order SET last_position=? WHERE domain=? AND last_position=0', ...values);
    throw new Error('Invalid private stage update plan');
}

function statements(entries: readonly StageRow[]): GuardedRunRequest[] {
    const result: GuardedRunRequest[] = [];
    for (let cursor = 0; cursor < entries.length;) {
        const entry = entries[cursor];
        if (entry.table.includes('#')) {
            result.push(updateStatement(entry));
            cursor++;
            continue;
        }
        const definition = tableDefinitions.get(entry.table);
        if (!definition) throw new Error('Invalid private stage row plan');
        const width = definition.columns.length;
        const values: SqlValue[] = [];
        const tuples: string[] = [];
        const placeholders = '(' + definition.columns.map(() => '?').join(',') + ')';
        while (entries[cursor]?.table === entry.table && values.length + width <= maxBinds) {
            const params = entries[cursor++].values;
            if (params.length !== width) throw new Error('Invalid private stage row width');
            values.push(...params);
            tuples.push(placeholders);
        }
        result.push({ kind: 'run', expectedChanges: tuples.length, params: values,
            sql: 'INSERT INTO ' + entry.table + ' (' + definition.columns.map(column => column.name).join(',') + ') VALUES ' + tuples.join(',') });
    }
    return result;
}

function expectedRows(groups: readonly (readonly StageRow[])[], cursor: number) {
    const rows = new Map<string, Map<string, readonly SqlValue[]>>();
    function set(table: string, values: readonly SqlValue[], replace = false) {
        const key = primaryKey(tableDefinitions.get(table)!, values);
        const tableRows = rows.get(table) ?? new Map<string, readonly SqlValue[]>();
        if (tableRows.has(key) !== replace) throw new Error('Conflicting private stage row plan');
        tableRows.set(key, values);
        rows.set(table, tableRows);
    }
    for (const [table, values] of defaultRows) set(table, values);
    for (let index = 0; index < cursor; index++) for (const { table, values } of groups[index]) {
        switch (table) {
            case 'practice_sessions#status': {
                const [status, end, winner, position, id] = values;
                const prior = rows.get('practice_sessions')?.get(JSON.stringify([id]));
                if (!prior) throw new Error('Missing Standard Practice staging session');
                set('practice_sessions', [...prior.slice(0, 4), status, end, winner, position, ...prior.slice(8)], true);
                break;
            }
            case 'practice_format#version': set('practice_format', [1, values[0]], true); break;
            case 'game_history_order#position': set('game_history_order', [values[1], values[0]], true); break;
            case 'game_revision#baseline': set('game_revision', [1, values[0]], true); break;
            default: {
                set(table, values);
                if (table === 'practice_participants' || table === 'practice_attempts') {
                    const prior = rows.get('practice_sessions')?.get(JSON.stringify([values[0]]));
                    if (!prior || typeof prior[9] !== 'number') throw new Error('Unexpected Standard Practice evidence revision');
                    set('practice_sessions', [...prior.slice(0, 9), prior[9] + 1], true);
                }
            }
        }
    }
    return rows;
}

async function verifyRows(database: Database, groups: readonly (readonly StageRow[])[], cursor: number) {
    const expected = expectedRows(groups, cursor);
    const unpublishedState = await database.query({ kind: 'first', sql: 'SELECT ' + unpublished + ' AS private' });
    if (unpublishedState?.private !== 1) throw new Error('Historical staging destination is already claimed');
    for (const table of [...captureTables, ...stageTables]) {
        const wanted = expected.get(table.name);
        for await (const values of readTable(database, table, table.name === 'historical_archive_chunk' ? 16 : undefined)) {
            const key = primaryKey(table, values);
            const planned = wanted?.get(key);
            if (!planned || !valuesEqual(planned, values)) throw new Error('Historical staging row mismatch in ' + table.name);
            wanted!.delete(key);
        }
        if (wanted?.size) throw new Error('Historical staging range is incomplete in ' + table.name);
    }
}

function archiveOperations(capture: SourceCapture): StageRow[][] {
    return [
        [row('historical_archive', capture.archiveId, sourceKey, capture.fenceEpoch, codecVersion,
            capture.present, capture.codeUnits, capture.sourceDigest)],
        ...capture.chunks.map((chunk, index) => [row('historical_archive_chunk', capture.archiveId, index, chunk)]),
    ];
}

function mappingOperations(capture: SourceCapture, index: SourceIndex | undefined, mapping: Mapping | undefined): StageRow[][] {
    const groups: StageRow[][] = [];
    if (index) for (const node of index.nodes) groups.push([row('historical_source_node', capture.archiveId, node.id, node.parent,
        node.sibling, node.occurrence, node.keyStart, node.keyEnd, node.valueStart, node.valueEnd, node.kind)]);
    if (mapping) {
        const items = [...mapping.items];
        for (const duplicate of [false, true]) for (const [node, item] of items) if ((item.duplicate !== null) === duplicate) {
            groups.push([row('historical_item', capture.archiveId, node, item.kind, item.disposition, item.duplicate)]);
        }
        for (const binding of mapping.bindings) groups.push([binding]);
        for (const decision of mapping.decisions) groups.push([decision]);
        for (const group of mapping.gameplay) groups.push(group.map(operation => {
            if (operation.table !== 'x01_workspace' && operation.table !== 'practice_workspace') return operation;
            return row(operation.table, ...operation.values.slice(0, -1), Math.max(1, mapping.playableFrames));
        }));
    }
    groups.push([
        row('practice_format#version', mapping?.practiceVersion ?? 1),
        row('game_history_order#position', mapping?.classicHistory ?? 0, 'classic'),
        row('game_history_order#position', mapping?.practiceHistory ?? 0, 'standard'),
        row('game_revision#baseline', Math.max(1, mapping?.playableFrames ?? 0)),
    ]);
    return groups;
}

function identityParams(capture: SourceCapture) {
    return [capture.archiveId, capture.fenceEpoch, capture.sourceDigest, codecVersion, mappingVersion, importerVersion] as const;
}

async function reserve(database: Database, capture: SourceCapture) {
    const existing = await database.query({ kind: 'first', sql: 'SELECT 1 FROM sqlite_schema WHERE name=? AND type=\'table\'', params: [progressTable] });
    if (!existing) await database.transaction([
        ...progressSchema.map(([, sql]) => ({ kind: 'run', sql } as const)),
        guard('INSERT INTO ' + progressTable + ' SELECT 1,?,?,?,?,?,?,0,NULL WHERE ' + pristine, ...identityParams(capture)),
    ]);
    return progress(database, capture);
}

async function progress(database: Database, capture: SourceCapture) {
    const [schema, rows] = await database.transaction([
        { kind: 'all', sql: "SELECT name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('table','trigger') LIMIT 5",
            params: [progressTable] },
        { kind: 'all', sql: 'SELECT * FROM ' + progressTable + ' LIMIT 2' },
    ]);
    if (schema.length !== progressSchema.length || progressSchema.some(([name, sql]) =>
        !schema.some(entry => entry.name === name && entry.sql === sql))) throw new Error('Invalid historical staging progress schema');
    const state = rows[0];
    const digest = state?.candidate_digest;
    if (rows.length !== 1 || state.id !== 1 || state.archive_id !== capture.archiveId || state.fence_epoch !== capture.fenceEpoch ||
        !(state.source_digest instanceof Uint8Array) || !sameBytes(state.source_digest, capture.sourceDigest) ||
        state.codec !== codecVersion || state.mapping !== mappingVersion || state.importer !== importerVersion ||
        typeof state.cursor !== 'number' || !Number.isSafeInteger(state.cursor) || state.cursor < 0 ||
        (digest !== null && (!(digest instanceof Uint8Array) || digest.length !== 32))) {
        throw new Error('Historical staging reservation mismatch');
    }
    return { cursor: state.cursor, digest };
}

function checkpoint(capture: SourceCapture, before: number, after: number, digest: Uint8Array | null = null) {
    return guard('UPDATE ' + progressTable + ' SET cursor=?,candidate_digest=? WHERE id=1 AND cursor=? AND candidate_digest IS NULL' +
        ' AND archive_id=? AND fence_epoch=? AND source_digest=? AND codec=? AND mapping=? AND importer=? AND ' + unpublished,
    after, digest, before, ...identityParams(capture));
}

function groupBytes(group: readonly StageRow[]) {
    return group.reduce((bytes, row) => bytes + 128 + row.values.reduce<number>((size, value) =>
        size + (value instanceof Uint8Array ? value.length : typeof value === 'string' ? value.length * 3 : 8), 0), 0);
}

async function writeBatches(database: Database, capture: SourceCapture, groups: readonly (readonly StageRow[])[],
    start: number, end: number, pause: () => Promise<void>) {
    let count = 0;
    for (let cursor = start; cursor < end;) {
        await pause();
        let next = cursor;
        let bytes = 0;
        const batch: StageRow[] = [];
        while (next < end) {
            const group = groups[next];
            const size = groupBytes(group);
            if (size > maxBatchBytes || group.length >= maxRows) throw new Error('Private stage batch capacity exceeded');
            if (group.length + batch.length >= maxRows || bytes + size > maxBatchBytes) break;
            batch.push(...group);
            bytes += size;
            next++;
        }
        await database.transaction([checkpoint(capture, cursor, next), ...statements(batch)]);
        count++;
        cursor = next;
    }
    return count;
}

async function verification(database: Database) {
    const [foreign, integrity, version] = await database.transaction([
        { kind: 'all', sql: 'PRAGMA foreign_key_check' },
        { kind: 'all', sql: 'PRAGMA integrity_check(1)' },
        { kind: 'first', sql: 'PRAGMA user_version' },
    ]);
    if (foreign.length || integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || version?.user_version !== 5) {
        throw new Error('Private historical SQLite integrity verification failed');
    }
}

function now() { return globalThis.performance?.now() ?? Date.now(); }

/** Only this closure opens the staging owner. Callers receive candidate evidence and a verifier handoff. */
export function createHistoricalStagingOwner(environment: StagingEnvironment) {
    let running = false;
    const database = createDatabaseOwner(() => environment.open(), historicalMigrations, 'private-historical-staging');

    async function stage(reader: SyntheticSourceReader, identity: CaptureIdentity, options: StageOptions = {}) {
        if (running) throw new Error('Historical staging is already running');
        running = true;
        const { createSha256 } = environment;
        const pause = async () => {
            if (options.signal?.aborted) throw new Error('Historical staging cancelled');
            await (environment.yieldBetweenBatches?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0)));
            if (options.signal?.aborted) throw new Error('Historical staging cancelled');
        };
        const timing = { capture: 0, parser: 0, mapping: 0, writes: 0, reopenVerification: 0, digest: 0 };
        let batches = 0;
        try {
            let started = now();
            const capture = await captureSource(reader, identity, createSha256);
            timing.capture = now() - started;
            await pause();
            await environment.preflight(capture.codeUnits * 6 + 1024 * 1024);
            const archive = archiveOperations(capture);
            const reserved = await reserve(database, capture);
            if (reserved.cursor <= archive.length) {
                await verifyRows(database, archive, reserved.cursor);
                started = now();
                if (reserved.cursor === 0) batches += await writeBatches(database, capture, archive, 0, 1, pause);
                batches += await writeBatches(database, capture, archive, Math.max(1, reserved.cursor), archive.length, pause);
                timing.writes += now() - started;
            }

            let index: SourceIndex | undefined;
            let mapping: Mapping | undefined;
            const failures: Mapping['blockers'] = [];
            if (capture.present === 1) {
                const text = await openCapture(capture, capture.chunks.map((payload, index) => ({ index, payload })), createSha256);
                started = now();
                try { index = indexSource(text!); }
                catch (error) {
                    if (!(error instanceof SourceIndexError)) throw error;
                    failures.push({ code: error.reason, offset: error.offset });
                }
                timing.parser = now() - started;
                if (index) {
                    started = now();
                    try { mapping = await mapHistoricalSource(capture.archiveId, index, createSha256); }
                    catch (error) {
                        if (!(error instanceof MappingLimitError)) throw error;
                        index = undefined;
                        failures.push({ code: 'mapping-capacity', offset: error.offset });
                    }
                    timing.mapping = now() - started;
                }
            }
            const groups = [...archive, ...mappingOperations(capture, index, mapping)];
            const current = await progress(database, capture);
            if (current.cursor > groups.length || (current.digest !== null && current.cursor !== groups.length)) {
                throw new Error('Invalid historical stage progress');
            }
            if (reserved.cursor > archive.length) await verifyRows(database, groups, current.cursor);
            if (current.cursor < groups.length) {
                let estimatedBytes = 0;
                for (let i = current.cursor; i < groups.length; i++) estimatedBytes += groupBytes(groups[i]);
                await environment.preflight(estimatedBytes * 4 + capture.codeUnits * 2);
            }
            started = now();
            batches += await writeBatches(database, capture, groups, current.cursor, groups.length, pause);
            timing.writes += now() - started;

            const baseline = Math.max(1, mapping?.playableFrames ?? 0);
            started = now();
            await pause();
            await database.close();
            await database.initialize();
            const reopened = await progress(database, capture);
            if (reopened.cursor !== groups.length) throw new Error('Historical stage commit was not preserved on reopen');
            await verifyRows(database, groups, reopened.cursor);
            await verification(database);
            const bootstrap = await createApplicationReads(database).inspectPrivateHistoricalBootstrap(baseline, mapping?.playableFrames ?? 0);
            timing.reopenVerification = now() - started;

            started = now();
            const digest = await stageDigest(database, createSha256);
            timing.digest = now() - started;
            if (reopened.digest !== null) {
                if (!sameBytes(reopened.digest, digest)) throw new Error('Historical candidate digest mismatch');
            } else {
                await pause();
                await database.transaction([checkpoint(capture, groups.length, groups.length, digest)]);
                await database.close();
                const sealed = await progress(database, capture);
                if (sealed.cursor !== groups.length || sealed.digest === null || !sameBytes(sealed.digest, digest)) {
                    throw new Error('Historical candidate seal was not preserved on reopen');
                }
            }

            const itemCounts: Record<string, Record<string, number>> = {};
            for (const item of mapping?.items.values() ?? []) {
                const counts = itemCounts[item.kind] ??= {};
                counts[item.disposition] = (counts[item.disposition] ?? 0) + 1;
            }
            const compatibility = [...(mapping?.compatibility.values() ?? [])];
            const classifications = new Uint8Array(index?.nodes.length ?? 0);
            for (const decision of mapping?.decisions ?? []) {
                const valueNode = decision.values[4];
                if (typeof valueNode !== 'number') continue;
                const disposition = decision.values[5];
                classifications[valueNode] = Math.max(classifications[valueNode],
                    disposition === 'unsupported' || disposition === 'blocker' ? 2 : 1);
            }
            const classifiedOccurrences = classifications.reduce((count, value) => count + Number(value === 1), 0);
            const excludedOccurrences = classifications.reduce((count, value) => count + Number(value === 2), 0);
            return {
                archiveId: capture.archiveId, sourceKey, sourceFenceEpoch: capture.fenceEpoch, sourceDigest: hex(capture.sourceDigest),
                present: capture.present === 1, sourceCodeUnits: capture.codeUnits, sourceBytes: capture.codeUnits * 2,
                codecVersion, mappingVersion, importerVersion, schemaVersion: 5, stagingDigest: hex(digest),
                bootstrapRevision: bootstrap.baseline, receiptFloor: bootstrap.floor, playableClassicFrames: bootstrap.playableFrames,
                itemCounts, compatibility, blockers: [...failures, ...(mapping?.blockers ?? [])],
                coverage: { nodes: index?.nodes.length ?? 0, classifiedOccurrences, excludedOccurrences,
                    decisions: mapping?.decisions.length ?? 0, bindings: mapping?.bindings.length ?? 0 },
                duplicateWitnesses: [...(mapping?.items.entries() ?? [])].flatMap(([nodeId, item]) =>
                    item.duplicate === null ? [] : [{ nodeId, canonicalNodeId: item.duplicate, kind: item.kind }]),
                generatedIdentities: mapping?.reservations ?? [],
                historyPositions: { classic: mapping?.classicHistory ?? 0, standard: mapping?.practiceHistory ?? 0 },
                verification: { batches, milliseconds: timing, foreignKeys: 'ok', integrity: 'ok' } as const,
            };
        } finally {
            try { await database.close(); } finally { running = false; }
        }
    }

    return { stage };
}

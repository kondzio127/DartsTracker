import type { RepositoryDatabase } from '../repositories/commandProtocol';
import type { SqlRow, SqlValue } from '../databaseOwner';
import { domainSeparator, finishDigest, hex, le64, utf16le, type CreateSha256, type Sha256 } from './sourceCapture';

type Column = { name: string; storage: 'integer' | 'text' | 'blob'; nullable: boolean };
interface Table {
    readonly name: string;
    readonly columns: readonly Column[];
    readonly key: readonly string[];
}

function table(name: string, keys: string, columns: string): Table {
    return { name, key: keys.split(' '), columns: columns.split(' ').map(spec => {
        const [name, type] = spec.split(':');
        return { name, storage: type.startsWith('i') ? 'integer' : type.startsWith('b') ? 'blob' : 'text',
            nullable: type.endsWith('?') };
    }) };
}

/** Fixed digest order, migration column order and primary key order for schema 005. */
export const stageTables = [
    table('players', 'id', 'id:t name:t nickname:t? flag:t? is_hidden:i created_at:t'),
    table('x01_matches', 'id', 'id:t start_score:i best_of_legs:i? best_of_sets:i? status:t created_at:t finished_at:t? abandoned_at:t? visit_completion_policy:t?'),
    table('x01_match_players', 'match_id player_id', 'match_id:t player_id:t position:i'),
    table('game_revision', 'id', 'id:i revision:i'),
    table('command_receipts', 'command_id', 'command_id:t command_content:t committed_revision:i'),
    table('x01_legs', 'match_id id', 'match_id:t id:t sequence:i starting_player_id:t winner_player_id:t?'),
    table('x01_visits', 'match_id leg_id id', 'match_id:t leg_id:t id:t sequence:i player_id:t credited_total:i remaining_before:i remaining_after:i is_bust:i is_checkout:i darts_used:i? created_at:t'),
    table('x01_visit_darts', 'match_id leg_id visit_id position', 'match_id:t leg_id:t visit_id:t position:i score:i? segment:i? multiplier:i? source:t? intention:t?'),
    table('x01_workspace', 'id', 'id:i match_id:t leg_id:t player_id:t turn_start_remaining:i turn_status:t input_revision:i'),
    table('x01_workspace_scores', 'workspace_id player_id', 'workspace_id:i match_id:t player_id:t remaining:i'),
    table('x01_workspace_darts', 'workspace_id position', 'workspace_id:i position:i score:i segment:i multiplier:i source:t? intention:t?'),
    table('classic_sessions', 'id', 'id:t workspace_id:t? max_target:i created_at:t finished_at:t winner_player_id:t? history_position:i'),
    table('classic_results', 'session_id player_id', 'session_id:t player_id:t position:i completed:i target_reached:i darts_thrown:i best_streak:i hits:t'),
    table('classic_workspace', 'singleton', 'singleton:i id:t max_target:i created_at:t player_index:i dart_slot:i input_revision:i completed_session_id:t?'),
    table('classic_workspace_players', 'workspace_id player_id', 'workspace_id:t player_id:t position:i state:t'),
    table('classic_undo', 'workspace_id input_revision', 'workspace_id:t input_revision:i player_id:t previous_state:t player_index:i dart_slot:i'),
    table('practice_format', 'id', 'id:i payload_version:i'),
    table('practice_sessions', 'id', 'id:t mode:t rules_revision:i created_at:t status:t ended_at:t? winner_player_id:t? history_position:i? next_ordinal:i evidence_revision:i'),
    table('practice_participants', 'session_id player_id', 'session_id:t player_id:t position:i'),
    table('practice_attempts', 'session_id ordinal', 'session_id:t ordinal:i player_id:t intended_target:i kind:t outcome:t? source:t? landing_kind:t? segment:i? multiplier:i?'),
    table('practice_workspace', 'id', 'id:i session_id:t input_revision:i'),
    table('historical_source_node', 'archive_id node_id', 'archive_id:t node_id:i parent_node:i? sibling_index:i name_occurrence:i? key_start:i? key_end:i? value_start:i value_end:i value_kind:t'),
    table('historical_item', 'archive_id node_id', 'archive_id:t node_id:i kind:t disposition:t duplicate_of:i?'),
    table('historical_binding', 'archive_id node_id target', 'archive_id:t node_id:i target:t target_key:b generated:i'),
    table('historical_field_decision', 'archive_id item_node field_code evidence_index', 'archive_id:t item_node:i field_code:i evidence_index:i value_node:i? disposition:t evidence_state:t rule_code:i witness_node:i?'),
    table('game_history_order', 'domain', 'domain:t last_position:i'),
    table('classic_winning_undo', 'workspace_id', 'workspace_id:t undo_revision:i session_id:t'),
] as const;

export const captureTables = [
    table('historical_archive', 'archive_id', 'archive_id:t source_key:t source_fence_epoch:t codec_version:i present:i code_units:i source_digest:b'),
    table('historical_archive_chunk', 'archive_id chunk_index', 'archive_id:t chunk_index:i payload:b'),
];

export const tableDefinitions = new Map([...stageTables, ...captureTables].map(table => [table.name, table]));
export const defaultRows = [
    ['game_revision', [1, 0]],
    ['practice_format', [1, 1]],
    ['game_history_order', ['classic', 0]],
    ['game_history_order', ['standard', 0]],
] as const;

export function primaryKey(table: Table, values: readonly SqlValue[]) {
    return JSON.stringify(table.key.map(key => values[table.columns.findIndex(column => column.name === key)]));
}

const pageSize = 128;
const tableName = (name: string) => '"' + name + '"';

export async function* readTable(database: RepositoryDatabase, table: Table, limit = pageSize) {
    const names = table.columns.map(column => tableName(column.name));
    const keyColumns = table.key.map(tableName).join(',');
    const order = keyColumns + (table.key.length > 1 ? '' : ' COLLATE BINARY');
    const columns = names.flatMap((name, index) => {
        const selected = [name, 'typeof(' + name + ') AS storage_' + index];
        if (table.columns[index].storage === 'text') selected.push('CAST(' + name + ' AS BLOB) AS bytes_' + index);
        return selected;
    }).join(',');
    let key: SqlValue[] | undefined;
    while (true) {
        const filter = key ? ' WHERE (' + keyColumns + ') > (' + key.map(() => '?').join(',') + ')' : '';
        const rows = await database.query({ kind: 'all', sql: 'SELECT ' + columns + ' FROM ' + tableName(table.name) +
            filter + ' ORDER BY ' + order + ' LIMIT ?', params: [...(key ?? []), limit] });
        for (const row of rows) yield checkedValues(table, row);
        if (rows.length < limit) return;
        key = table.key.map(name => rows[rows.length - 1][name] as SqlValue);
    }
}

function exactUtf8(value: string, bytes: unknown) {
    if (!(bytes instanceof Uint8Array)) return false;
    let offset = 0;
    for (const char of value) {
        const point = char.codePointAt(0)!;
        if (point === 0 || (point >= 0xd800 && point <= 0xdfff)) return false;
        if (point <= 0x7f) {
            if (bytes[offset++] !== point) return false;
            continue;
        }
        const length = point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
        const leading = [0, 0, 0xc0, 0xe0, 0xf0][length];
        if (bytes[offset++] !== (leading | point >>> (6 * (length - 1)))) return false;
        for (let shift = 6 * (length - 2); shift >= 0; shift -= 6) {
            if (bytes[offset++] !== (0x80 | ((point >>> shift) & 0x3f))) return false;
        }
    }
    return offset === bytes.length;
}

function checkedValues(table: Table, row: SqlRow): SqlValue[] {
    return table.columns.map((column, index) => {
        const value = row[column.name];
        const storage = row['storage_' + index];
        if ((storage === 'null' && value === null && column.nullable) ||
            (storage === column.storage && (
                (storage === 'integer' && typeof value === 'number' && Number.isSafeInteger(value)) ||
                (storage === 'text' && typeof value === 'string' && exactUtf8(value, row['bytes_' + index])) ||
                (storage === 'blob' && value instanceof Uint8Array)))) return value as SqlValue;
        throw new Error('Invalid historical SQLite storage class or transport value in ' + table.name + '.' + column.name);
    });
}

function frame(hash: Sha256, value: unknown) {
    const encoded = utf16le(JSON.stringify(value));
    hash.update(le64(encoded.length));
    hash.update(encoded);
}

export async function stageDigest(database: RepositoryDatabase, createSha256: CreateSha256): Promise<Uint8Array> {
    const hash = createSha256();
    hash.update(domainSeparator('stage'));
    const encoding = await database.query({ kind: 'first', sql: 'PRAGMA encoding' });
    if (encoding?.encoding !== 'UTF-8') throw new Error('Historical staging requires UTF-8 SQLite key ordering');
    for (const table of stageTables) {
        const count = (await database.query({ kind: 'first', sql: 'SELECT count(*) AS count FROM ' + tableName(table.name) }))?.count;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
            (table.name === 'command_receipts' && count !== 0)) throw new Error('Invalid historical stage table count');
        frame(hash, [table.name, table.columns.map(column => column.name), count]);
        let read = 0;
        for await (const values of readTable(database, table)) {
            frame(hash, values.map(value => value instanceof Uint8Array ? ['blob', hex(value)] : value));
            read++;
        }
        if (read !== count) throw new Error('Historical stage changed during digest');
    }
    return finishDigest(hash);
}

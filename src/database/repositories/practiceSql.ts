
import type { GuardedRunRequest, SqlParams, SqlRow } from '../databaseOwner';
import { bindableText } from './commandProtocol';

export function write(sql: string, params: SqlParams, expectedChanges = 1): GuardedRunRequest {
    return { kind: 'run', sql, params, expectedChanges };
}

export function text(row: SqlRow, column: string): string {
    const value = row[column];
    if (typeof value !== 'string') throw new Error('Invalid stored practice text ' + column);
    return value;
}

export function count(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new TypeError('Invalid ' + label);
    }
    return value;
}

export function timestamp(value: unknown): string {
    const date = bindableText(value, 'timestamp');
    if (!Number.isFinite(Date.parse(date))) throw new TypeError('Invalid practice timestamp');
    return date;
}

export function participants(value: unknown): string[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 4) throw new TypeError('Select one to four players');
    const ids = Array.from(value, id => bindableText(id, 'participant ID'));
    if (ids.includes('') || new Set(ids).size !== ids.length) throw new TypeError('Expected distinct nonempty participant IDs');
    return ids;
}

export function matchingPlayers(ids: string[], visibleOnly = false) {
    return { kind: 'all', sql: 'SELECT id FROM players WHERE id IN (' + (ids.length ? ids.map(() => '?').join(', ') : 'NULL') + ')' + (visibleOnly ? ' AND is_hidden=0' : ''),
        params: ids } as const;
}

export type PracticeWriteResult<Snapshot, Rejection extends string> =
    | { status: 'committed'; committedRevision: number; snapshot: Snapshot }
    | { status: 'retryable'; revision: number; cause?: unknown }
    | { status: 'stale'; revision: number }
    | { status: 'conflict' }
    | { status: 'uncertain'; cause: unknown }
    | { status: 'rejected'; reason: Rejection };

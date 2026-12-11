import type { SqlRow } from '../databaseOwner';
import { count, write } from './practiceSql';

type HistoryLane = 'classic' | 'standard';

export function historyPosition(domain: HistoryLane) {
    return { kind: 'first', sql: 'SELECT last_position FROM game_history_order WHERE domain=?', params: [domain] } as const;
}

export function allocateHistoryPosition(domain: HistoryLane, row: SqlRow | null) {
    const last = count(row?.last_position, 'history high-water mark');
    if (last === Number.MAX_SAFE_INTEGER) return null;
    const position = last + 1;
    return { position, advance: write('UPDATE game_history_order SET last_position=? WHERE domain=? AND last_position=?',
        [position, domain, last]) };
}

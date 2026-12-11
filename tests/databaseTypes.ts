// Compile-only checks: this function is never executed and opens no database.
import { queryDatabase, withDatabaseTransaction, RunResult, SqlRow } from '../src/database/database';
export function checkDatabaseRequestTypes() {
    const run: Promise<RunResult> = queryDatabase({ kind: 'run', sql: 'INSERT ...', params: ['a'] });
    const first: Promise<{ id: string } | null> = queryDatabase<{ id: string }>({ kind: 'first', sql: 'SELECT id FROM players' });
    const all: Promise<{ id: string }[]> = queryDatabase<{ id: string }>({ kind: 'all', sql: 'SELECT id FROM players' });
    const batch: Promise<[RunResult, SqlRow | null, SqlRow[]]> = withDatabaseTransaction([
        { kind: 'run', sql: 'UPDATE ...', expectedChanges: 1 },
        { kind: 'first', sql: 'SELECT ...' },
        { kind: 'all', sql: 'SELECT ...' },
    ]);
    // @ts-expect-error Public query callbacks are no longer supported.
    queryDatabase(async () => null);
    // @ts-expect-error Public transaction callbacks are no longer supported.
    withDatabaseTransaction(async () => null);
    // @ts-expect-error Callback elements cannot be part of a statement batch.
    withDatabaseTransaction([async () => null]);
    // @ts-expect-error Guards require a transaction to roll back the write.
    queryDatabase({ kind: 'run', sql: 'UPDATE ...', expectedChanges: 1 });
    // @ts-expect-error Read requests have no affected-row count.
    withDatabaseTransaction([{ kind: 'first', sql: 'SELECT 1', expectedChanges: 1 }]);
    // @ts-expect-error A first request returns one row or null, never a row array.
    const incorrect: Promise<SqlRow[]> = queryDatabase({ kind: 'first', sql: 'SELECT 1' });
    return { run, first, all, batch, incorrect };
}

// A typed read-only total cannot enter the modern X01 history or statistics input.
import type { CompatibilityRecord } from '../src/database/repositories/historicalMembership';
import type { Match } from '../src/types/domain';

export function checkCompatibilityType() {
    const origin = { archiveId: 'synthetic', nodeId: 2, parentNode: 1, siblingIndex: 0, valueRange: [4, 8] } as const;
    const compatibility: CompatibilityRecord = { kind: 'x01-aggregate', origin,
        visits: [{ source: origin, total: 40, checkout: 'legacy-reported' }] };
    // @ts-expect-error Read-only aggregate evidence cannot be treated as an observed match.
    const modern: Match = compatibility;
    return modern;
}

import { initialSchema } from './migrations/001_initial';
import { commandSchema } from './migrations/002_game_commands';
import { x01Schema } from './migrations/003_x01_history';
import { practiceSchema } from './migrations/004_practice';
import { historicalImportSchema } from './migrations/005_historical_import';
import { freshGameStoreSchema } from './migrations/006_fresh_game_store';
import { backfillClassicWinningUndo } from './migrations/classicWinningBackfill';
import { runTransaction } from './transactionBoundary';

export interface Migration { readonly version: number; readonly sql: string; readonly validation?: 'classic-winning-undo' }
export const historicalMigrations: readonly Migration[] = Object.freeze([
    Object.freeze({ version: 1, sql: initialSchema }),
    Object.freeze({ version: 2, sql: commandSchema }),
    Object.freeze({ version: 3, sql: x01Schema }),
    Object.freeze({ version: 4, sql: practiceSchema }),
    Object.freeze({ version: 5, sql: historicalImportSchema, validation: 'classic-winning-undo' }),
]);
// The existing owner entry points remain on 005. Only fresh provisioning uses 006.
export const migrations = historicalMigrations;
export const freshGameMigrations: readonly Migration[] = Object.freeze([
    ...historicalMigrations,
    Object.freeze({ version: 6, sql: freshGameStoreSchema }),
]);

/** Minimal adapter implemented by Expo in production and real SQLite in tests. */
export interface MigrationDatabase {
    execAsync(sql: string): Promise<void>;
    runAsync(sql: string, params: (string | number)[]): Promise<{ changes: number }>;
    getFirstAsync<T>(sql: string): Promise<T | null>;
    getAllAsync<T>(sql: string): Promise<T[]>;
    isInTransactionAsync(): Promise<boolean>;
}

export async function readSchemaVersion(db: MigrationDatabase): Promise<number> {
    const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if (!row || !Number.isInteger(row.user_version) || row.user_version < 0) throw new Error('Invalid SQLite schema version');
    return row.user_version;
}

export function supportedVersion(definitions: readonly Migration[]): number {
    definitions.forEach((migration, index) => {
        if (migration.version !== index + 1) throw new Error('Migrations must be consecutive starting at 1');
    });
    return definitions.length;
}

/** Caller owns the connection: no concurrent statements may enter this transaction. */
export async function migrateDatabase(db: MigrationDatabase, definitions = migrations, freshEpoch?: string): Promise<void> {
    const latest = supportedVersion(definitions);
    const current = await readSchemaVersion(db);
    if (freshEpoch !== undefined && (current !== 0 || definitions !== freshGameMigrations)) {
        throw new Error('Fresh initialization requires an empty schema and the fresh migration list');
    }
    if (current > latest) throw new Error(`Database version ${current} is newer than supported version ${latest}`);
    if (current === latest) return;
    await runTransaction(db, async () => {
        for (const migration of definitions) {
            if (migration.version <= current) continue;
            await db.execAsync(migration.sql);
            if (migration.validation === 'classic-winning-undo') await backfillClassicWinningUndo(db);
            // This value comes only from the validated, immutable migration list.
            await db.execAsync(`PRAGMA user_version = ${migration.version}`);
        }
        if (freshEpoch !== undefined) {
            const result = await db.runAsync('INSERT INTO game_store_identity VALUES (1, ?)', [freshEpoch]);
            if (result.changes !== 1) throw new Error('Fresh database identity was not initialized');
        }
        if ((await db.getAllAsync('PRAGMA foreign_key_check')).length) throw new Error('SQLite foreign key check failed');
    });
}

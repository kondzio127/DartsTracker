import type { DatabaseConnection } from './databaseOwner';
import { openFreshRuntime } from './freshGameRuntime';
import { createNativeRevisionEvidence } from './nativeRevisionEvidence';

export type NativeOpenMode = 'memory' | 'read-only' | 'immutable' | 'existing-writer';

// Implemented by a platform lease. The game file is private to that lease.
export interface NativeGameLease {
    path: string;
    readRecord(): Promise<string | null>;
    replaceRecord(expected: string, next: string): Promise<boolean>;
    requireVacant(): Promise<void>;
    createEmpty(): Promise<void>;
    witness(): Promise<{ stamp: string; wal: boolean }>;
    release(): Promise<void>;
}

export function openNativeFreshGameDatabase(lease: NativeGameLease, adapter: {
    connect(mode: NativeOpenMode): Promise<DatabaseConnection>;
    newEpoch(): Promise<string>;
    metadata: { id(): string; now(): string };
}) {
    const evidence = createNativeRevisionEvidence(lease.path, {
        read: () => lease.readRecord(),
        replace: (expected, next) => lease.replaceRecord(expected, next),
    });
    const openConnections = new Set<DatabaseConnection>();
    async function connect(mode: NativeOpenMode) {
        const db = await adapter.connect(mode);
        openConnections.add(db);
        return {
            ...db,
            async closeAsync() {
                await db.closeAsync();
                openConnections.delete(db);
            },
        };
    }
    return openFreshRuntime({
        ...evidence,
        path: lease.path,
        newEpoch: adapter.newEpoch,
        requireVacant: () => lease.requireVacant(),
        openScratch: () => connect('memory'),
        async createReservedFile() {
            await lease.createEmpty();
            return connect('existing-writer');
        },
        async openExisting(prove) {
            const before = await lease.witness();
            const probe = await connect(before.wal ? 'read-only' : 'immutable');
            try { await prove(probe); }
            finally { await probe.closeAsync(); }
            const after = await lease.witness();
            if (before.stamp !== after.stamp || before.wal !== after.wal) throw new Error('Native SQLite file changed during validation');
            return connect('existing-writer');
        },
        async release() {
            if (openConnections.size) throw new Error('Native SQLite close is unresolved. Restart the app process.');
            await lease.release();
        },
    }, adapter.metadata);
}

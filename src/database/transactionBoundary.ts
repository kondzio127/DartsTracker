interface TransactionConnection {
    execAsync(sql: string): Promise<void>;
    isInTransactionAsync(): Promise<boolean>;
}

type TransactionPhase = 'begin' | 'statements' | 'commit';

export class AffectedRowCountError extends Error {
    constructor(readonly statementIndex: number, readonly expected: number, readonly actual: number) {
        super(`Statement ${statementIndex} expected ${expected} affected rows but changed ${actual}`);
        this.name = 'AffectedRowCountError';
    }
}

export class TransactionOutcomeUnknownError extends Error {
    constructor(readonly phase: TransactionPhase, readonly cause: unknown, readonly cleanupError?: unknown) {
        super(`SQLite transaction outcome could not be confirmed after ${phase}`);
        this.name = 'TransactionOutcomeUnknownError';
    }
}

/** Internal only. The owner serializes the entire boundary on its dedicated connection. */
export async function runTransaction(db: TransactionConnection, task: () => Promise<void>, mode: 'deferred' | 'immediate' = 'deferred'): Promise<void> {
    let phase: TransactionPhase = 'begin';
    try {
        await db.execAsync(mode === 'immediate' ? 'BEGIN IMMEDIATE' : 'BEGIN');
        phase = 'statements';
        await task();
        phase = 'commit';
        await db.execAsync('COMMIT');
    } catch (error) {
        let active: boolean;
        try {
            active = await db.isInTransactionAsync();
            if (active) await db.execAsync('ROLLBACK');
        } catch (cleanupError) {
            throw new TransactionOutcomeUnknownError(phase, error, cleanupError);
        }
        // COMMIT can take effect before its acknowledgement is lost. An inactive
        // transaction here also allows for a SQLite-initiated rollback.
        if (phase === 'commit' && !active) throw new TransactionOutcomeUnknownError(phase, error);
        throw error;
    }
}

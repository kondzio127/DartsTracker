import type { X01OperationResult } from '../application/x01Operations';
import type { X01InputContext } from './gameStore';

export type X01ConfirmationStatus =
    | { kind: 'idle' | 'saving' | 'retry' }
    | { kind: 'recovery'; reason: 'unreadable' | 'unexpected' };

type PreparedConfirmation = {
    candidate: string;
    result: X01OperationResult;
};
type Attempt = {
    context: X01InputContext;
    result: X01OperationResult;
    snapshot: object;
    prepared: PreparedConfirmation;
};
type PendingWrite = PreparedConfirmation & { previous: string | null };

export function createX01Confirmation({ read, write, enqueue }: {
    read: () => Promise<string | null>;
    write: (candidate: string) => Promise<void>;
    enqueue: <T>(operation: () => Promise<T>) => Promise<T>;
}) {
    let status: X01ConfirmationStatus = { kind: 'idle' };
    let attempt: Attempt | undefined;
    let uncertain: PendingWrite | undefined;
    const listeners = new Set<() => void>();

    function update(next: X01ConfirmationStatus) {
        status = next;
        listeners.forEach(listener => listener());
    }

    const locked = () => status.kind === 'saving' || status.kind === 'recovery';

    function discardIfStale(isCurrent: (context: X01InputContext) => boolean) {
        if (attempt && !locked() && !isCurrent(attempt.context)) {
            attempt = undefined;
            update({ kind: 'idle' });
        }
    }

    function acknowledge(result: X01OperationResult, publish: (result: X01OperationResult) => void) {
        // Keep the lock through synchronous store subscriber notifications.
        publish(result);
        attempt = undefined;
        uncertain = undefined;
        update({ kind: 'idle' });
        return result;
    }

    async function reconcile(pending: PendingWrite, publish: (result: X01OperationResult) => void) {
        let actual: string | null;
        try {
            actual = await read();
        } catch {
            update({ kind: 'recovery', reason: 'unreadable' });
            return;
        }
        if (actual === pending.candidate) return acknowledge(pending.result, publish);
        if (actual === pending.previous) {
            uncertain = undefined;
            update({ kind: 'retry' });
        } else {
            update({ kind: 'recovery', reason: 'unexpected' });
        }
    }

    function confirm(
        context: X01InputContext,
        snapshot: object,
        isCurrent: (context: X01InputContext) => boolean,
        compute: () => X01OperationResult | undefined,
        prepare: (result: X01OperationResult) => PreparedConfirmation,
        publish: (result: X01OperationResult) => void,
    ) {
        if (locked() || !isCurrent(context)) return Promise.resolve(undefined);
        if (!attempt || !isCurrent(attempt.context)) {
            const result = compute();
            if (!result) return Promise.resolve(undefined);
            attempt = { context, snapshot, result, prepared: prepare(result) };
        } else if (attempt.snapshot !== snapshot) {
            attempt = { ...attempt, snapshot, prepared: prepare(attempt.result) };
        }
        return save(attempt.prepared, publish);
    }

    // Automatic finishes and checkout corrections also publish only after the
    // complete envelope is acknowledged. They have no reusable Manual draft.
    function save({ result, candidate }: PreparedConfirmation, publish: (result: X01OperationResult) => void) {
        if (locked()) return Promise.resolve(undefined);
        update({ kind: 'saving' });
        return enqueue(async () => {
            let previous: string | null;
            try {
                previous = await read();
            } catch {
                // No write has been attempted. The draft can still be edited.
                update({ kind: 'retry' });
                return;
            }
            try {
                if (previous !== candidate) await write(candidate);
            } catch {
                uncertain = { previous, candidate, result };
                return reconcile(uncertain, publish);
            }
            return acknowledge(result, publish);
        });
    }

    function check(publish: (result: X01OperationResult) => void) {
        if (status.kind !== 'recovery' || !uncertain) return Promise.resolve(undefined);
        const pending = uncertain;
        update({ kind: 'saving' });
        return enqueue(() => reconcile(pending, publish));
    }

    return {
        status: () => status,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        locked, discardIfStale, confirm, check, save,
    };
}

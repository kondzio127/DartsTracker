import { readCommand } from '../application/pendingCommand';
import type { DatabaseConnection, FreshCommit, FreshCommitEvidence, SqlRow } from './databaseOwner';
import type { InstallationBinding, InstallationRecord } from './freshGameRuntime';
import { prepareGameCommand } from './repositoryPersistence';
import { canonicalReceipt, isAuthorityEpoch } from './repositories/canonicalReceipt';
import { readRevision, revisionNumber } from './repositories/receiptEvidence';

interface EvidenceStore {
    read(): Promise<string | null>;
    replace(expected: string, next: string): Promise<boolean>;
}

type RecordWithEvidence = InstallationRecord & { revision: number; intent?: FreshCommit };

function decode(raw: string | null, path: string): RecordWithEvidence {
    if (raw === null) throw new Error('Native installation evidence is missing');
    const record = JSON.parse(raw) as RecordWithEvidence;
    if (!record || record.path !== path || !Number.isSafeInteger(record.revision) || record.revision < 0) {
        throw new Error('Native installation evidence is invalid');
    }
    if (record.state === 'new' || record.state === 'provisioning') {
        if (record.revision !== 0 || record.intent !== undefined ||
            (record.state === 'provisioning' && !isAuthorityEpoch(record.epoch))) {
            throw new Error('Invalid native provisioning evidence');
        }
        return record;
    }
    if (record.state !== 'established' || !isAuthorityEpoch(record.epoch)) throw new Error('Invalid native installation epoch');
    const intent = record.intent;
    if (intent !== undefined && (!intent || intent.expectedRevision !== record.revision ||
        record.revision >= Number.MAX_SAFE_INTEGER || typeof intent.commandId !== 'string' || !intent.commandId ||
        canonicalReceipt(intent.content, record.epoch).expectedRevision !== record.revision)) {
        throw new Error('Invalid native commit intent');
    }
    return record;
}

function sameCommand(left: FreshCommit | undefined, right: FreshCommit) {
    return left?.commandId === right.commandId && left.expectedRevision === right.expectedRevision && left.content === right.content;
}

export function createNativeRevisionEvidence(path: string, store: EvidenceStore) {
    async function load() {
        const raw = await store.read();
        return { raw: raw!, record: decode(raw, path) };
    }

    async function replace(raw: string, record: RecordWithEvidence) {
        if (!await store.replace(raw, JSON.stringify(record))) throw new Error('Native installation evidence changed');
    }

    const binding: InstallationBinding = {
        async read() {
            const { record } = await load();
            return record.state === 'new' ? { state: 'new', path } : { state: record.state, path, epoch: record.epoch };
        },
        async compareAndSet(expected, next) {
            const { raw, record } = await load();
            if (expected.path !== path || next.path !== path || expected.state !== record.state ||
                (expected.state !== 'new' && (!('epoch' in record) || expected.epoch !== record.epoch))) return false;
            if ((record.state !== 'new' || next.state !== 'provisioning') &&
                (record.state !== 'provisioning' || next.state !== 'established' || record.epoch !== next.epoch)) {
                throw new Error('Invalid installation transition');
            }
            await replace(raw, { ...next, revision: 0 });
            return true;
        },
    };

    const commitEvidence: FreshCommitEvidence = {
        async arm(command) {
            const { raw, record } = await load();
            if (record.state !== 'established' || record.intent || record.revision !== command.expectedRevision ||
                canonicalReceipt(command.content, record.epoch).expectedRevision !== record.revision) {
                throw new Error('Native revision evidence cannot arm this commit');
            }
            const { commandId, expectedRevision, content } = command;
            await replace(raw, { ...record, intent: { commandId, expectedRevision, content } });
        },
        async confirm(command) {
            const { raw, record } = await load();
            if (record.state !== 'established' || !sameCommand(record.intent, command)) {
                throw new Error('Native revision evidence cannot confirm this commit');
            }
            await replace(raw, { state: record.state, path, epoch: record.epoch, revision: record.revision + 1 });
        },
    };

    async function verifyRevision(db: DatabaseConnection, epoch: string) {
        const { raw, record } = await load();
        if (record.state === 'new' || record.epoch !== epoch) throw new Error('Native binding epoch mismatch');
        const revision = revisionNumber(await db.getFirstAsync<SqlRow>(readRevision.sql));
        if (!record.intent) {
            if (revision !== record.revision) throw new Error('Database revision does not match independent installation evidence');
            return;
        }
        // At the old revision an armed write may have committed before rollback of the database.
        if (revision !== record.revision + 1) throw new Error('Armed SQLite commit has no provable outcome');
        const intent = record.intent;
        const proof = await db.getFirstAsync<SqlRow>(`SELECT p.command_bytes, p.repository
            FROM pending_game_command p JOIN command_receipts r ON r.command_id=p.command_id
            WHERE p.singleton=1 AND p.expected_revision=? AND p.authority_epoch=?
              AND p.command_id=? AND p.sealed_receipt_id IS NULL AND r.acknowledged=0
              AND r.committed_revision=? AND r.command_content=?`,
        [record.revision, epoch, intent.commandId, revision, intent.content]);
        if (!proof || !(proof.command_bytes instanceof Uint8Array)) throw new Error('Native intent has no exact pending receipt');
        const input = readCommand(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(proof.command_bytes));
        const identity = prepareGameCommand(input);
        if (typeof identity === 'string' || input.domain !== proof.repository || identity.authorityEpoch !== epoch ||
            !sameCommand(identity, intent)) throw new Error('Pending command disagrees with native intent');
        await replace(raw, { state: 'established', path, epoch, revision });
    }

    return { binding, commitEvidence, verifyRevision };
}

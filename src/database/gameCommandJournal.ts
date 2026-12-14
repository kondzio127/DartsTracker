import { commandBytes, readCommand, readSlot, slotBytes, type Acknowledgement, type GameCommand,
    type PendingCommandStorage } from '../application/pendingCommand';
import type { GuardedRunRequest, SqlRow } from './databaseOwner';
import { prepareGameCommand } from './repositoryPersistence';
import { AuthorityQuarantine, authorityWritePredicate, readAuthority, requireAuthority,
    type AuthorityContext } from './repositories/authorityState';
import type { RepositoryDatabase } from './repositories/commandProtocol';
import { readRevision, revisionNumber, validateReceipt } from './repositories/receiptEvidence';
import { AffectedRowCountError } from './transactionBoundary';

type FreshAuthority = Extract<AuthorityContext, { kind: 'fresh' }>;
const pending = { kind: 'first', sql: 'SELECT * FROM pending_game_command' } as const;
const exactSlot = 'singleton=1 AND authority_epoch=? AND command_id=? AND repository=? AND expected_revision=?'
    + ' AND format=1 AND command_bytes=? AND sealed_receipt_id IS ?';
const exactReceipt = 'command_id=? AND command_content=? AND committed_revision=?';
const encoder = new TextEncoder();

function entry(input: GameCommand, bytes: string, epoch: string, sealedId: string | null) {
    const identity = prepareGameCommand(input);
    if (typeof identity === 'string' || identity.authorityEpoch !== epoch) throw new AuthorityQuarantine('pending');
    const id = identity.commandId;
    const revision = identity.expectedRevision;
    return {
        slotParams: [epoch, id, input.domain, revision, encoder.encode(bytes), sealedId],
        receiptParams: [id, identity.content, revision + 1],
    };
}

export function pendingCommandGuard(input: GameCommand, epoch: string, id: string, revision: number, content: string): GuardedRunRequest {
    const prepared = entry(input, commandBytes(input), epoch, null);
    if (prepared.receiptParams[0] !== id || prepared.receiptParams[1] !== content || input.command.expectedRevision !== revision) {
        throw new AuthorityQuarantine('pending');
    }
    return { kind: 'run', expectedChanges: 1,
        sql: 'UPDATE pending_game_command SET format=format WHERE ' + exactSlot, params: prepared.slotParams };
}

function decode(row: SqlRow | null, epoch: string, revision: number) {
    if (!row) return null;
    if (!(row.command_bytes instanceof Uint8Array)) throw new AuthorityQuarantine('pending');
    const bytes = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(row.command_bytes);
    const input = readCommand(bytes);
    const { commandId, expectedRevision } = input.command;
    const sealed = row.sealed_receipt_id === commandId;
    if (row.singleton !== 1 || row.authority_epoch !== epoch || row.command_id !== commandId || row.repository !== input.domain ||
        row.expected_revision !== expectedRevision || expectedRevision > revision || row.format !== 1 ||
        (!sealed && row.sealed_receipt_id !== null) || (sealed && expectedRevision >= revision)) {
        throw new AuthorityQuarantine('pending');
    }
    entry(input, bytes, epoch, sealed ? commandId : null);
    return slotBytes({ command: bytes, committedRevision: sealed ? expectedRevision + 1 : null });
}

export function createGameCommandJournal(database: RepositoryDatabase, context: FreshAuthority): PendingCommandStorage {
    const { epoch } = context;
    const scope = readAuthority(context);

    async function read() {
        const [revisionRow, authority, row] = await database.transaction([readRevision, scope, pending]);
        const revision = revisionNumber(revisionRow);
        requireAuthority(context, authority, revision);
        return decode(row, epoch, revision);
    }

    async function receipt(commandId: string) {
        const [revisionRow, authority, row] = await database.transaction([readRevision, scope, {
            kind: 'first', sql: 'SELECT * FROM command_receipts WHERE command_id=?', params: [commandId],
        }]);
        const revision = revisionNumber(revisionRow);
        requireAuthority(context, authority, revision);
        if (!row) return null;
        if (row.acknowledged !== 0 && row.acknowledged !== 1) throw new AuthorityQuarantine('receipt');
        return { ...validateReceipt(row, revision, 0, epoch), acknowledged: row.acknowledged === 1 };
    }

    function acknowledgement(saved: NonNullable<Awaited<ReturnType<typeof receipt>>>): Acknowledgement {
        // The frozen canonical receipt verifier already checked the epoch and repository grammar.
        return { domain: JSON.parse(saved.content)[2], authorityEpoch: epoch,
            commandId: saved.id, committedRevision: saved.slot };
    }

    return {
        read,
        async readAcknowledgement(commandId) {
            const saved = await receipt(commandId);
            return saved?.acknowledged ? acknowledgement(saved) : null;
        },
        async findAcknowledged(input) {
            if (await read() !== null) throw new AuthorityQuarantine('pending');
            const saved = await receipt(input.command.commandId);
            if (!saved) return null;
            if (!saved.acknowledged) throw new AuthorityQuarantine('receipt');
            const { receiptParams } = entry(input, commandBytes(input), epoch, null);
            return saved.content === receiptParams[1] && saved.slot === receiptParams[2] ? acknowledgement(saved) : 'conflict';
        },
        async compareAndSet(expected, next) {
            const authority = authorityWritePredicate(context);
            if (expected === null && next !== null) {
                const slot = readSlot(next);
                const input = readCommand(slot.command);
                const { slotParams } = entry(input, slot.command, epoch, null);
                if (slot.committedRevision !== null) throw new AuthorityQuarantine('pending');
                try {
                    await database.transaction([{ kind: 'run', expectedChanges: 1, sql: `INSERT INTO pending_game_command
                        (singleton, authority_epoch, command_id, repository, expected_revision, format, command_bytes)
                        SELECT 1, ?, ?, ?, ?, 1, ? FROM game_revision WHERE id=1 AND revision>=?
                        AND ${authority.sql} AND NOT EXISTS (SELECT 1 FROM pending_game_command)
                        AND NOT EXISTS (SELECT 1 FROM command_receipts WHERE command_id=? AND acknowledged=1)`,
                    params: [...slotParams.slice(0, 5), input.command.expectedRevision, ...authority.params, input.command.commandId] }]);
                    return true;
                } catch (error) { if (error instanceof AffectedRowCountError) return false; throw error; }
            }
            if (expected === null || next !== null) throw new AuthorityQuarantine('pending');
            const slot = readSlot(expected);
            const input = readCommand(slot.command);
            const sealed = slot.committedRevision !== null;
            const { slotParams, receiptParams } = entry(input, slot.command, epoch, sealed ? input.command.commandId : null);
            try {
                await database.transaction([{ kind: 'run', expectedChanges: 1, sql: `DELETE FROM pending_game_command
                    WHERE ${exactSlot} AND ${authority.sql} AND ${sealed ? '' : 'NOT '}
                    EXISTS (SELECT 1 FROM command_receipts WHERE ${exactReceipt}${sealed ? ' AND acknowledged=1' : ''})`,
                params: [...slotParams, ...authority.params, ...receiptParams] }]);
                return true;
            } catch (error) { if (error instanceof AffectedRowCountError) return false; throw error; }
        },
        async acknowledge(expected, sealed, confirmation) {
            const slot = readSlot(expected);
            const input = readCommand(slot.command);
            const { commandId, expectedRevision } = input.command;
            if (slot.committedRevision !== null || sealed !== slotBytes({ ...slot, committedRevision: expectedRevision + 1 })
                || confirmation.commandId !== commandId || confirmation.authorityEpoch !== epoch
                || confirmation.committedRevision !== expectedRevision + 1 || confirmation.domain !== input.domain) {
                throw new AuthorityQuarantine('pending');
            }
            const { slotParams, receiptParams } = entry(input, slot.command, epoch, null);
            const authority = authorityWritePredicate(context);
            try {
                await database.transaction([
                    { kind: 'run', expectedChanges: 1, sql: `UPDATE command_receipts SET acknowledged=1
                        WHERE ${exactReceipt} AND acknowledged=0 AND ${authority.sql}
                        AND EXISTS (SELECT 1 FROM pending_game_command WHERE ${exactSlot})`,
                    params: [...receiptParams, ...authority.params, ...slotParams] },
                    { kind: 'run', expectedChanges: 1, sql: `UPDATE pending_game_command SET sealed_receipt_id=?
                        WHERE ${exactSlot} AND EXISTS (SELECT 1 FROM command_receipts WHERE ${exactReceipt} AND acknowledged=1)`,
                    params: [commandId, ...slotParams, ...receiptParams] },
                ]);
                return { updated: true, first: true };
            } catch (error) {
                if (!(error instanceof AffectedRowCountError)) throw error;
                const saved = await receipt(commandId);
                return { updated: saved?.acknowledged === true && saved.content === receiptParams[1] &&
                    saved.slot === receiptParams[2] && await read() === sealed, first: false };
            }
        },
    };
}

import type { ReceiptContinuity } from './receiptEvidence';
import type { Player } from '../../types/domain';
import type { GuardedRunRequest, SqlRow } from '../databaseOwner';
import {
    bindableText, checkedFields, commandFailure, prepareIdentity, readRevision,
    requiredText, revisionNumber, type CommandIdentity, type CommandAuthority, type CommandFailure,
} from './commandProtocol';

export type PlayerVisibility = 'all' | 'visible' | 'hidden';
type PlayerEdits = Partial<Pick<Player, 'name' | 'nickname' | 'flag'>>;

export type PlayerCommand = CommandIdentity & (
    | { readonly kind: 'create'; readonly player: Readonly<Player> }
    | { readonly kind: 'edit'; readonly playerId: string; readonly changes: Readonly<PlayerEdits> }
    | { readonly kind: 'set-hidden'; readonly playerId: string; readonly hidden: boolean }
);

export interface PlayerSnapshot {
    revision: number;
    players: Player[];
}

export type PlayerCommandResult =
    | { status: 'committed'; committedRevision: number; snapshot: PlayerSnapshot }
    | { status: 'retryable'; revision: number; cause?: unknown }
    | { status: 'stale'; revision: number }
    | { status: 'conflict' }
    | { status: 'rejected'; reason: 'duplicate-player-id' | 'player-not-found' }
    | CommandFailure;

export interface PlayerRepository {
    listPlayers(visibility?: PlayerVisibility): Promise<Player[]>;
    findPlayer(id: string): Promise<Player | null>;
    snapshot(): Promise<PlayerSnapshot>;
    execute(command: PlayerCommand): Promise<PlayerCommandResult>;
    recover(command: PlayerCommand, sealed?: boolean): Promise<PlayerCommandResult>;
}

const playerSelect = 'SELECT id, name, nickname, flag, is_hidden, created_at FROM players';
export const readPlayers = { kind: 'all', sql: `${playerSelect} ORDER BY id` } as const;
const editableFields = ['name', 'nickname', 'flag'] as const;
type EditableField = typeof editableFields[number];

function readSnapshot(revisionRow: SqlRow | null, rows: SqlRow[]): PlayerSnapshot {
    return { revision: revisionNumber(revisionRow), players: orderedPlayers(rows) };
}

function readPlayer(row: SqlRow): Player {
    const { id, name, nickname, flag, is_hidden, created_at } = row;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof created_at !== 'string'
        || (nickname !== null && typeof nickname !== 'string') || (flag !== null && typeof flag !== 'string')
        || (is_hidden !== 0 && is_hidden !== 1)) throw new Error('Invalid stored player');
    return { id, name, nickname: nickname ?? undefined, flag: flag ?? undefined, isHidden: is_hidden === 1, createdAt: created_at };
}

export function orderedPlayers(rows: SqlRow[]): Player[] {
    // SQL supplies the stable ID order for names that compare equal in the UI locale.
    return rows.map(readPlayer).sort((left, right) => left.name.localeCompare(right.name));
}

function optionalText(value: unknown, field: string): string | null {
    return value === undefined ? null : bindableText(value, field);
}

function editValues(changes: PlayerEdits): [EditableField, string | null][] {
    const keys = checkedFields(changes, editableFields, 'Player edits');
    if (!keys.length) throw new TypeError('Player edits require at least one supported attribute');
    const fields: [EditableField, string | null][] = [];
    for (const field of editableFields) {
        if (keys.includes(field)) {
            const value = field === 'name' ? requiredText(changes.name, field) : optionalText(changes[field], field);
            fields.push([field, value]);
        }
    }
    return fields;
}

function playerMutation(command: PlayerCommand): { playerId: string; content: readonly unknown[]; statement: GuardedRunRequest } {
    const commandFields = ['kind', 'commandId', 'expectedRevision', 'authorityEpoch'];
    switch (command.kind) {
        case 'create': {
            checkedFields(command, [...commandFields, 'player'], 'Create command');
            const { player } = command;
            checkedFields(player, ['id', 'name', 'nickname', 'flag', 'isHidden', 'createdAt'], 'Player');
            const { id: inputId, name, nickname, flag, isHidden, createdAt } = player;
            const id = requiredText(inputId, 'Player ID');
            if (isHidden !== undefined && typeof isHidden !== 'boolean') throw new TypeError('Invalid hidden state');
            const values = [id, requiredText(name, 'Name'), optionalText(nickname, 'Nickname'),
                optionalText(flag, 'Flag'), isHidden ? 1 : 0, requiredText(createdAt, 'Created at')];
            return { playerId: id, content: values, statement: { kind: 'run', expectedChanges: 1,
                sql: `INSERT INTO players (id, name, nickname, flag, is_hidden, created_at)
                    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
                params: values,
            } };
        }
        case 'edit': {
            checkedFields(command, [...commandFields, 'playerId', 'changes'], 'Edit command');
            const id = bindableText(command.playerId, 'Player ID');
            const fields = editValues(command.changes);
            return { playerId: id, content: [id, fields], statement: { kind: 'run', expectedChanges: 1,
                sql: `UPDATE players SET ${fields.map(([field]) => `${field} = ?`).join(', ')} WHERE id = ?`,
                params: [...fields.map(([, value]) => value), id],
            } };
        }
        case 'set-hidden': {
            checkedFields(command, [...commandFields, 'playerId', 'hidden'], 'Visibility command');
            const id = bindableText(command.playerId, 'Player ID');
            const hidden = command.hidden;
            if (typeof hidden !== 'boolean') throw new TypeError('Invalid hidden state');
            return { playerId: id, content: [id, hidden], statement: { kind: 'run', expectedChanges: 1,
                sql: 'UPDATE players SET is_hidden = ? WHERE id = ?', params: [hidden ? 1 : 0, id],
            } };
        }
        default: throw new TypeError('Unsupported player command');
    }
}

export function preparePlayerCommand(command: PlayerCommand) {
    if (!command || typeof command !== 'object') throw new TypeError('Expected a player command');
    const { kind } = command;
    const { playerId, statement, content } = playerMutation(command);
    return { ...prepareIdentity(command, 'player', kind, content), kind, playerId, statement };
}

export function createPlayerRepository(authority: CommandAuthority): PlayerRepository {
    const { database } = authority;
    async function reconcile(command: ReturnType<typeof preparePlayerCommand>, acknowledged = false, cause?: unknown, plannedAt?: ReceiptContinuity): Promise<PlayerCommandResult> {
        try {
            const continuity = plannedAt ?? await authority.captureContinuity();
            const [revisionRow, authorityRow, receipts, players] = await database.transaction([...authority.reads(command), readPlayers]);
            const snapshot = readSnapshot(revisionRow, players);
            const receipt = authority.observe(command, snapshot.revision, authorityRow, receipts, acknowledged);
            if (receipt?.status === 'committed') return { ...receipt, snapshot };
            await authority.checkReady(snapshot.revision, continuity);
            if (receipt) return receipt;

            const playerExists = snapshot.players.some(player => player.id === command.playerId);
            if (command.kind === 'create' && playerExists) return { status: 'rejected', reason: 'duplicate-player-id' };
            if (command.kind !== 'create' && !playerExists) return { status: 'rejected', reason: 'player-not-found' };
            return { status: 'retryable', revision: snapshot.revision, cause };
        } catch (error) {
            return commandFailure(error);
        }
    }

    return {
        async listPlayers(visibility = 'all') {
            if (visibility === 'all') return orderedPlayers(await database.query(readPlayers));
            if (visibility !== 'visible' && visibility !== 'hidden') throw new TypeError('Invalid player visibility filter');
            const rows = await database.query({ kind: 'all', sql: `${playerSelect} WHERE is_hidden = ? ORDER BY id`,
                params: [visibility === 'hidden' ? 1 : 0] });
            return orderedPlayers(rows);
        },
        async findPlayer(id) {
            const row = await database.query({ kind: 'first', sql: `${playerSelect} WHERE id = ?`, params: [bindableText(id, 'Player ID')] });
            return row ? readPlayer(row) : null;
        },
        async snapshot() {
            const [revision, players] = await database.transaction([readRevision, readPlayers]);
            return readSnapshot(revision, players);
        },
        async execute(command) {
            const prepared = preparePlayerCommand(command);
            try {
                const plannedAt = await authority.captureContinuity();
                if (authority.epoch !== undefined) {
                    const observed = await reconcile(prepared, false, undefined, plannedAt);
                    if (observed.status !== 'retryable') return observed;
                }
                await authority.commit(prepared, [prepared.statement], plannedAt);
            } catch (error) {
                const failure = commandFailure(error);
                if (failure.status === 'quarantined') return failure;
                return reconcile(prepared, false, error);
            }
            return reconcile(prepared, true);
        },
        async recover(command, sealed = false) {
            return reconcile(preparePlayerCommand(command), sealed);
        },
    };
}

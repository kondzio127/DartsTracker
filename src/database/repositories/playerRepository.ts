import type { Player } from '../../types/domain';
import type { createDatabaseOwner, GuardedRunRequest, SqlRow } from '../databaseOwner';

type PlayerDatabase = Pick<ReturnType<typeof createDatabaseOwner>, 'query' | 'transaction'>;
export type PlayerVisibility = 'all' | 'visible' | 'hidden';
type PlayerEdits = Partial<Pick<Player, 'name' | 'nickname' | 'flag'>>;

interface CommandIdentity {
    readonly commandId: string;
    readonly expectedRevision: number;
}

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
    | { status: 'uncertain'; cause: unknown };

export interface PlayerRepository {
    listPlayers(visibility?: PlayerVisibility): Promise<Player[]>;
    findPlayer(id: string): Promise<Player | null>;
    snapshot(): Promise<PlayerSnapshot>;
    execute(command: PlayerCommand): Promise<PlayerCommandResult>;
    recover(command: PlayerCommand): Promise<PlayerCommandResult>;
}

const playerSelect = 'SELECT id, name, nickname, flag, is_hidden, created_at FROM players';
const readPlayers = { kind: 'all', sql: `${playerSelect} ORDER BY id` } as const;
const readRevision = { kind: 'first', sql: 'SELECT revision FROM game_revision WHERE id = 1' } as const;
const editableFields = ['name', 'nickname', 'flag'] as const;
type EditableField = typeof editableFields[number];

function readSnapshot(revisionRow: SqlRow | null, rows: SqlRow[]): PlayerSnapshot {
    const revision = revisionRow?.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('Missing or invalid game revision');
    }
    return { revision, players: orderedPlayers(rows) };
}

function readPlayer(row: SqlRow): Player {
    const { id, name, nickname, flag, is_hidden, created_at } = row;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof created_at !== 'string'
        || (nickname !== null && typeof nickname !== 'string') || (flag !== null && typeof flag !== 'string')
        || (is_hidden !== 0 && is_hidden !== 1)) throw new Error('Invalid stored player');
    return { id, name, nickname: nickname ?? undefined, flag: flag ?? undefined, isHidden: is_hidden === 1, createdAt: created_at };
}

function orderedPlayers(rows: SqlRow[]): Player[] {
    // SQL supplies the stable ID order for names that compare equal in the UI locale.
    return rows.map(readPlayer).sort((left, right) => left.name.localeCompare(right.name));
}

function playerText(value: unknown, field: string): string {
    // Native SQLite bridges must round-trip text without truncation or replacement.
    if (typeof value !== 'string' || /[\u0000\uD800-\uDFFF]/u.test(value)) {
        throw new TypeError(`${field} must be well-formed text without a NUL character`);
    }
    return value;
}

function requiredText(value: unknown, field: string): string {
    const text = playerText(value, field);
    if (!text.trim()) throw new TypeError(`${field} must be a nonblank string`);
    return text;
}

function optionalText(value: unknown, field: string): string | null {
    return value === undefined ? null : playerText(value, field);
}

function checkedFields(value: unknown, allowed: readonly string[], label: string): string[] {
    if (!value || typeof value !== 'object') throw new TypeError(`${label} must be a plain object`);
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError(`${label} must be a plain object`);
    for (const key of Reflect.ownKeys(value)) {
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !allowed.includes(key) || !field?.enumerable || !('value' in field)) {
            throw new TypeError(`${label} contains unsupported fields`);
        }
    }
    return Object.keys(value);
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
    const commandFields = ['kind', 'commandId', 'expectedRevision'];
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
            const id = playerText(command.playerId, 'Player ID');
            const fields = editValues(command.changes);
            return { playerId: id, content: [id, fields], statement: { kind: 'run', expectedChanges: 1,
                sql: `UPDATE players SET ${fields.map(([field]) => `${field} = ?`).join(', ')} WHERE id = ?`,
                params: [...fields.map(([, value]) => value), id],
            } };
        }
        case 'set-hidden': {
            checkedFields(command, [...commandFields, 'playerId', 'hidden'], 'Visibility command');
            const id = playerText(command.playerId, 'Player ID');
            const hidden = command.hidden;
            if (typeof hidden !== 'boolean') throw new TypeError('Invalid hidden state');
            return { playerId: id, content: [id, hidden], statement: { kind: 'run', expectedChanges: 1,
                sql: 'UPDATE players SET is_hidden = ? WHERE id = ?', params: [hidden ? 1 : 0, id],
            } };
        }
        default: throw new TypeError('Unsupported player command');
    }
}

function prepareCommand(command: PlayerCommand) {
    if (!command || typeof command !== 'object') throw new TypeError('Expected a player command');
    const { expectedRevision, kind } = command;
    const commandId = requiredText(command.commandId, 'Command ID');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
        throw new TypeError('Expected revision must be a nonnegative safe integer with room to advance');
    }
    const { playerId, statement, content: mutation } = playerMutation(command);
    // The fixed field order and versioned representation bind the ID to its normalized inputs.
    const content = JSON.stringify([1, 'player', kind, expectedRevision, mutation]);
    return { commandId, expectedRevision, kind, playerId, statement, content };
}

export function createPlayerRepository(database: PlayerDatabase): PlayerRepository {
    async function reconcile(command: ReturnType<typeof prepareCommand>, acknowledged = false, cause?: unknown): Promise<PlayerCommandResult> {
        try {
            const committedRevision = command.expectedRevision + 1;
            const [revisionRow, receipts, players] = await database.transaction([
                readRevision,
                { kind: 'all', sql: `SELECT command_id, command_content, committed_revision FROM command_receipts
                    WHERE command_id = ? OR committed_revision = ?`, params: [command.commandId, committedRevision] },
                readPlayers,
            ]);
            const snapshot = readSnapshot(revisionRow, players);
            for (const receipt of receipts) {
                if (typeof receipt.command_content !== 'string' || typeof receipt.committed_revision !== 'number'
                    || !Number.isSafeInteger(receipt.committed_revision) || receipt.committed_revision < 1
                    || receipt.committed_revision > snapshot.revision) throw new Error('Invalid command receipt or game revision');
            }
            const receipt = receipts.find(row => row.command_id === command.commandId);
            if (receipt) {
                if (receipt.command_content !== command.content) return { status: 'conflict' };
                if (receipt.committed_revision !== committedRevision) {
                    throw new Error('Command receipt and game revision disagree');
                }
                return { status: 'committed', committedRevision, snapshot };
            }
            if (acknowledged) throw new Error('Committed command receipt could not be found');
            if (snapshot.revision >= committedRevision && receipts.length === 0) {
                throw new Error('Advanced game revision has no receipt for the expected command slot');
            }
            if (snapshot.revision !== command.expectedRevision) return { status: 'stale', revision: snapshot.revision };
            const playerExists = snapshot.players.some(player => player.id === command.playerId);
            if (command.kind === 'create' && playerExists) return { status: 'rejected', reason: 'duplicate-player-id' };
            if (command.kind !== 'create' && !playerExists) return { status: 'rejected', reason: 'player-not-found' };
            return { status: 'retryable', revision: snapshot.revision, cause };
        } catch (error) {
            return { status: 'uncertain', cause: error };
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
            const row = await database.query({ kind: 'first', sql: `${playerSelect} WHERE id = ?`, params: [playerText(id, 'Player ID')] });
            return row ? readPlayer(row) : null;
        },
        async snapshot() {
            const [revision, players] = await database.transaction([readRevision, readPlayers]);
            return readSnapshot(revision, players);
        },
        async execute(command) {
            const prepared = prepareCommand(command);
            const { commandId, expectedRevision, content, statement } = prepared;
            try {
                await database.transaction([
                    { kind: 'run', expectedChanges: 1, sql: 'UPDATE game_revision SET revision = revision + 1 WHERE id = 1 AND revision = ?',
                        params: [expectedRevision] },
                    { kind: 'run', expectedChanges: 1,
                        sql: 'INSERT INTO command_receipts (command_id, command_content, committed_revision) VALUES (?, ?, ?) ON CONFLICT(command_id) DO NOTHING',
                        params: [commandId, content, expectedRevision + 1] },
                    statement,
                ]);
            } catch (error) {
                return reconcile(prepared, false, error);
            }
            return reconcile(prepared, true);
        },
        async recover(command) {
            return reconcile(prepareCommand(command));
        },
    };
}

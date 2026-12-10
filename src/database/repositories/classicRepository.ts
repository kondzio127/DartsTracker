
import { advanceClassicTurn, buildClassicResults } from '../../application/classicOperations';
import { applyAroundTheClockDart, createInitialAroundTheClockState, getCompletedTargetCount, type AroundTheClockState } from '../../engine/aroundTheClock';
import type { AroundTheClockPlayerResult, AroundTheClockSession } from '../../types/domain';
import type { GuardedRunRequest, SqlRow } from '../databaseOwner';
import {
    bindableText, checkedFields, commandWrites, prepareIdentity, readReceipts, readRevision, receiptState, requiredText, revisionNumber,
    type CommandIdentity, type PreparedIdentity, type RepositoryDatabase,
} from './commandProtocol';
import { count, matchingPlayers, participants, text, timestamp, write, type PracticeWriteResult } from './practiceSql';

const undoLimit = 500;

export interface ClassicInputContext {
    readonly workspaceId: string;
    readonly inputRevision: number;
    readonly playerId: string;
    readonly dartSlot: number;
}

export interface ClassicWorkspace {
    context: ClassicInputContext;
    playerIds: string[];
    playerIndex: number;
    maxTarget: number;
    createdAt: string;
    statesByPlayer: Record<string, AroundTheClockState>;
    undoDepth: number;
    completedSessionId?: string;
    winnerPlayerId?: string;
}

export interface ClassicSnapshot { revision: number; workspace: ClassicWorkspace | null }

export type ClassicCommand = CommandIdentity & (
    | { kind: 'start'; workspaceId: string; playerIds: readonly string[]; maxTarget?: number; now: string }
    | { kind: 'dart'; context: ClassicInputContext; hit: boolean; historyId: string; now: string }
    | { kind: 'undo' | 'reset'; context: ClassicInputContext }
);

type Rejection = 'player-not-found' | 'stale-input' | 'already-completed' | 'nothing-to-undo' | 'counter-limit';
type Result = PracticeWriteResult<ClassicSnapshot, Rejection>;

export interface ClassicRepository {
    listSessions(): Promise<AroundTheClockSession[]>;
    restoreWorkspace(): Promise<ClassicSnapshot>;
    execute(command: ClassicCommand): Promise<Result>;
    recover(command: ClassicCommand): Promise<Result>;
}

export const classicWorkspaceReads = [
    { kind: 'first', sql: `SELECT w.*, s.winner_player_id, s.history_position AS completed_revision,
        (SELECT count(*) FROM classic_undo u WHERE u.workspace_id=w.id) AS undo_depth
        FROM classic_workspace w LEFT JOIN classic_sessions s ON s.id=w.completed_session_id WHERE w.singleton=1` },
    { kind: 'all', sql: `SELECT p.* FROM classic_workspace w JOIN classic_workspace_players p ON p.workspace_id=w.id
        WHERE w.singleton=1 ORDER BY p.position` },
] as const;
const lastUndo = { kind: 'first', sql: `SELECT u.* FROM classic_workspace w JOIN classic_undo u ON u.workspace_id=w.id
    WHERE w.singleton=1 ORDER BY u.input_revision DESC LIMIT 1` } as const;

export function prepareClassicCommand(input: ClassicCommand) {
    const common = ['kind', 'commandId', 'expectedRevision'];
    if (input?.kind === 'start') {
        checkedFields(input, [...common, 'workspaceId', 'playerIds', 'maxTarget', 'now'], 'Classic start');
        const workspaceId = requiredText(input.workspaceId, 'workspace ID');
        const playerIds = participants(input.playerIds);
        const maxTarget = count(input.maxTarget === undefined ? 20 : input.maxTarget, 'maximum target', 1);
        const now = timestamp(input.now);
        return { identity: prepareIdentity(input, 'classic', input.kind, [workspaceId, playerIds, maxTarget, now]),
            command: { ...input, workspaceId, playerIds, maxTarget, now } };
    }
    if (input?.kind !== 'dart' && input?.kind !== 'undo' && input?.kind !== 'reset') throw new TypeError('Unknown Classic command');
    checkedFields(input, input.kind === 'dart' ? [...common, 'context', 'hit', 'historyId', 'now'] : [...common, 'context'], 'Classic command');
    checkedFields(input.context, ['workspaceId', 'inputRevision', 'playerId', 'dartSlot'], 'Classic context');
    const context = {
        workspaceId: requiredText(input.context.workspaceId, 'workspace ID'), inputRevision: count(input.context.inputRevision, 'input revision', 1),
        playerId: bindableText(input.context.playerId, 'player ID'), dartSlot: count(input.context.dartSlot, 'dart slot', 0, 2),
    };
    if (input.kind === 'dart') {
        if (typeof input.hit !== 'boolean') throw new TypeError('Expected a Classic hit or miss');
        const historyId = requiredText(input.historyId, 'history ID');
        const now = timestamp(input.now);
        return { identity: prepareIdentity(input, 'classic', input.kind, [context, input.hit, historyId, now]),
            command: { ...input, context, now, historyId } };
    }
    return { identity: prepareIdentity(input, 'classic', input.kind, [context]), command: { ...input, context } };
}

function hits(value: unknown): Record<number, number> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid Classic hit counts');
    return Object.fromEntries(Object.entries(value).map(([key, amount]) => {
        const number = count(Number(key), 'hit target', 1);
        if (String(number) !== key) throw new Error('Invalid Classic hit target');
        return [number, count(amount, 'hits')];
    }));
}

function playerState(encoded: string, maxTarget: number): AroundTheClockState {
    const state: unknown = JSON.parse(encoded);
    if (typeof state !== 'object' || state === null || !('maxTarget' in state) || state.maxTarget !== maxTarget
        || !('isFinished' in state) || typeof state.isFinished !== 'boolean') throw new Error('Invalid Classic checkpoint');
    const row = state as Record<string, unknown>;
    const restored = { maxTarget, currentTarget: count(row.currentTarget, 'target', 1, maxTarget), isFinished: state.isFinished,
        dartsThrown: count(row.dartsThrown, 'darts thrown'), bestStreak: count(row.bestStreak, 'best streak'),
        currentStreak: count(row.currentStreak, 'current streak'), hitsByNumber: hits(row.hitsByNumber) };
    if (restored.currentStreak > restored.bestStreak || restored.bestStreak > restored.dartsThrown
        || getCompletedTargetCount(restored) > restored.dartsThrown || (restored.isFinished && restored.currentTarget !== maxTarget)) {
        throw new Error('Contradictory Classic checkpoint');
    }
    return restored;
}

export function decodeClassicWorkspace(revision: number, head: SqlRow | null, rows: SqlRow[]): ClassicSnapshot {
    if (!head) return { revision, workspace: null };
    const workspaceId = text(head, 'id');
    const playerIndex = count(head.player_index, 'player index', 0, rows.length - 1);
    const maxTarget = count(head.max_target, 'maximum', 1);
    const playerIds = rows.map(row => text(row, 'player_id'));
    if (playerIds.includes('')) throw new Error('Invalid Classic workspace participant');
    const statesByPlayer = Object.fromEntries(rows.map((row, index) => {
        if (row.position !== index) throw new Error('Missing Classic participant position');
        return [text(row, 'player_id'), playerState(text(row, 'state'), maxTarget)];
    }));
    const inputRevision = count(head.input_revision, 'input revision', 1, revision);
    const completedSessionId = head.completed_session_id === null ? undefined : text(head, 'completed_session_id');
    const winnerPlayerId = head.winner_player_id === null ? undefined : text(head, 'winner_player_id');
    const finished = playerIds.filter(id => statesByPlayer[id].isFinished);
    const undoDepth = count(head.undo_depth, 'Undo depth', 0, undoLimit);
    if (completedSessionId === undefined ? finished.length !== 0
        : finished.length !== 1 || winnerPlayerId !== finished[0] || winnerPlayerId !== playerIds[playerIndex] || undoDepth === 0 || head.completed_revision !== inputRevision) {
        throw new Error('Invalid Classic result linkage');
    }
    return { revision, workspace: { context: { workspaceId, inputRevision, playerId: playerIds[playerIndex],
        dartSlot: count(head.dart_slot, 'dart slot', 0, 2) }, playerIds, playerIndex, maxTarget,
        createdAt: text(head, 'created_at'), statesByPlayer, undoDepth, completedSessionId, winnerPlayerId } };
}

function plan(command: ReturnType<typeof prepareClassicCommand>['command'], alive: ClassicWorkspace | null,
    undo: SqlRow | null, validPlayers: number): GuardedRunRequest[] | Rejection {
    const revision = command.expectedRevision + 1;
    const writes: GuardedRunRequest[] = [];
    if (command.kind === 'start') {
        if (validPlayers !== command.playerIds.length) return 'player-not-found';
        if (alive) writes.push(write('DELETE FROM classic_workspace WHERE singleton=1 AND id=?', [alive.context.workspaceId]));
        writes.push(write(`INSERT INTO classic_workspace
            (singleton,id,max_target,created_at,player_index,dart_slot,input_revision) VALUES (1,?,?,?,0,0,?)`,
        [command.workspaceId, command.maxTarget, command.now, revision]));
        const state = JSON.stringify(createInitialAroundTheClockState(command.maxTarget));
        for (const [position, id] of command.playerIds.entries()) {
            writes.push(write('INSERT INTO classic_workspace_players VALUES (?,?,?,?)', [command.workspaceId, id, position, state]));
        }
        return writes;
    }
    const { context } = command;
    if (!alive || alive.context.workspaceId !== context.workspaceId || alive.context.inputRevision !== context.inputRevision
        || alive.context.playerId !== context.playerId || alive.context.dartSlot !== context.dartSlot) return 'stale-input';
    const { workspaceId, playerId, dartSlot, inputRevision } = context;
    if (command.kind === 'reset') return [write('DELETE FROM classic_workspace WHERE singleton=1 AND id=? AND input_revision=?', [workspaceId, inputRevision])];

    const update = (playerIndex: number, nextSlot: number, completed: string | null) =>
        write(`UPDATE classic_workspace SET player_index=?, dart_slot=?, completed_session_id=?, input_revision=?
            WHERE singleton=1 AND id=? AND input_revision=? AND completed_session_id IS ?
                AND player_index=? AND dart_slot=?`,
        [playerIndex, nextSlot, completed, revision, workspaceId, inputRevision, alive.completedSessionId ?? null, alive.playerIndex, dartSlot]);
    const saveState = (id: string, state: AroundTheClockState) =>
        write('UPDATE classic_workspace_players SET state=? WHERE workspace_id=? AND player_id=?', [JSON.stringify(state), workspaceId, id]);

    if (command.kind === 'undo') {
        if (!undo) return 'nothing-to-undo';
        const oldPlayer = text(undo, 'player_id');
        const index = count(undo.player_index, 'Undo player index', 0, alive.playerIds.length - 1);
        const previous = playerState(text(undo, 'previous_state'), alive.maxTarget);
        if (alive.playerIds[index] !== oldPlayer || previous.isFinished
            || previous.dartsThrown + 1 !== alive.statesByPlayer[oldPlayer].dartsThrown
            || (alive.completedSessionId !== undefined && (oldPlayer !== alive.winnerPlayerId || undo.input_revision !== inputRevision))) throw new Error('Invalid Classic Undo checkpoint');
        writes.push(update(index, count(undo.dart_slot, 'Undo dart slot', 0, 2), null),
            saveState(oldPlayer, previous),
            write('DELETE FROM classic_undo WHERE workspace_id=? AND input_revision=?', [workspaceId, count(undo.input_revision, 'Undo revision', 1, inputRevision)]));
        if (alive.completedSessionId !== undefined) {
            writes.push(write('DELETE FROM classic_sessions WHERE id=? AND workspace_id=?', [alive.completedSessionId, workspaceId]));
        }
        return writes;
    }
    if (command.kind !== 'dart') throw new Error('Unsupported Classic mutation');
    if (alive.completedSessionId !== undefined) return 'already-completed';
    const current = alive.statesByPlayer[playerId];
    if (current.dartsThrown === Number.MAX_SAFE_INTEGER) return 'counter-limit';
    const state = applyAroundTheClockDart(current, command.hit);
    writes.push(write('INSERT INTO classic_undo VALUES (?,?,?,?,?,?)',
        [workspaceId, revision, playerId, JSON.stringify(current), alive.playerIndex, dartSlot]), saveState(playerId, state));
    if (alive.undoDepth === undoLimit) {
        writes.push(write(`DELETE FROM classic_undo WHERE workspace_id=? AND input_revision=
            (SELECT min(input_revision) FROM classic_undo WHERE workspace_id=?)`, [workspaceId, workspaceId]));
    }
    if (!state.isFinished) {
        const next = advanceClassicTurn(alive.playerIndex, dartSlot, alive.playerIds.length);
        writes.push(update(next.playerIndex, next.dartSlot, null));
        return writes;
    }
    writes.push(write('INSERT INTO classic_sessions VALUES (?,?,?,?,?,?,?)',
        [command.historyId, workspaceId, alive.maxTarget, alive.createdAt, command.now, playerId, revision]));
    const results = buildClassicResults(alive.playerIds, { ...alive.statesByPlayer, [playerId]: state });
    for (const [position, result] of results.entries()) {
        const { playerId: id, completed, targetReached, dartsThrown, bestStreak, hitsByNumber } = result;
        writes.push(write('INSERT INTO classic_results VALUES (?,?,?,?,?,?,?,?)',
            [command.historyId, id, position, +completed, targetReached, dartsThrown, bestStreak, JSON.stringify(hitsByNumber)]));
    }
    writes.push(update(alive.playerIndex, dartSlot, command.historyId));
    return writes;
}

export const classicHistoryReads = [
    { kind: 'all', sql: 'SELECT * FROM classic_sessions ORDER BY history_position' },
    { kind: 'all', sql: 'SELECT * FROM classic_results ORDER BY session_id,position' },
] as const;

export function decodeClassicHistory(sessions: SqlRow[], rows: SqlRow[]): AroundTheClockSession[] {
    const grouped = new Map<string, AroundTheClockPlayerResult[]>();
    for (const row of rows) {
        const id = text(row, 'session_id');
        const results = grouped.get(id) ?? [];
        results.push({ playerId: text(row, 'player_id'), completed: row.completed === 1,
            targetReached: count(row.target_reached, 'targets reached'), dartsThrown: count(row.darts_thrown, 'darts thrown'),
            bestStreak: count(row.best_streak, 'best streak'), hitsByNumber: hits(JSON.parse(text(row, 'hits'))) });
        grouped.set(id, results);
    }
    return sessions.map((row): AroundTheClockSession => {
        const id = text(row, 'id');
        const results = grouped.get(id) ?? [];
        return { id, playerIds: results.map(result => result.playerId),
            winnerPlayerId: row.winner_player_id === null ? undefined : text(row, 'winner_player_id'),
            createdAt: text(row, 'created_at'), finishedAt: text(row, 'finished_at'), maxTarget: count(row.max_target, 'maximum', 1), results };
    });
}

export function createClassicRepository(database: RepositoryDatabase): ClassicRepository {
    async function reconcile(identity: PreparedIdentity, acknowledged: boolean, cause?: unknown): Promise<Result> {
        try {
            const [row, receipts, head, members] = await database.transaction([readRevision, readReceipts(identity), ...classicWorkspaceReads]);
            const revision = revisionNumber(row);
            const status = receiptState(identity, revision, receipts, acknowledged);
            if (status && status.status !== 'committed') return status;
            const snapshot = decodeClassicWorkspace(revision, head, members);
            return status ? { ...status, snapshot }
                : status ?? { status: 'retryable', revision, cause };
        } catch (error) { return { status: 'uncertain', cause: error }; }
    }
    return {
        async listSessions() {
            const [sessions, rows] = await database.transaction(classicHistoryReads);
            return decodeClassicHistory(sessions, rows);
        },
        async restoreWorkspace() {
            const [row, head, members] = await database.transaction([readRevision, ...classicWorkspaceReads]);
            return decodeClassicWorkspace(revisionNumber(row), head, members);
        },
        async execute(input) {
            const { identity, command } = prepareClassicCommand(input);
            let statements;
            try {
                const [row, receipts, head, members, ...extra] = await database.transaction([
                    readRevision, readReceipts(identity), ...classicWorkspaceReads,
                    ...(command.kind === 'start' ? [matchingPlayers(command.playerIds)] : command.kind === 'undo' ? [lastUndo] : []),
                ]);
                const revision = revisionNumber(row);
                const receipt = receiptState(identity, revision, receipts, false);
                if (receipt && receipt.status !== 'committed') return receipt;
                const snapshot = decodeClassicWorkspace(revision, head, members);
                if (receipt) return { ...receipt, snapshot };
                const first = extra[0];
                statements = plan(command, snapshot.workspace, first && !Array.isArray(first) ? first : null, Array.isArray(first) ? first.length : 0);
                if (typeof statements === 'string') return { status: 'rejected', reason: statements };
            } catch (error) { return { status: 'uncertain', cause: error }; }
            try { await database.transaction([...commandWrites(identity), ...statements]); }
            catch (error) { return reconcile(identity, false, error); }
            return reconcile(identity, true);
        },
        recover(input) { return reconcile(prepareClassicCommand(input).identity, false); },
    };
}

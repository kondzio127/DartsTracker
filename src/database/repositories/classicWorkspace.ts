import { advanceClassicTurn, buildClassicResults } from '../../application/classicOperations';
import { applyAroundTheClockDart, getCompletedTargetCount, type AroundTheClockState } from '../../engine/aroundTheClock';
import type { SqlRow } from '../databaseOwner';
import { count, text } from './practiceSql';

export const undoLimit = 500;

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

export const classicWorkspaceReads = [
    { kind: 'first', sql: `SELECT w.*, s.winner_player_id, s.history_position, s.workspace_id AS result_workspace, s.max_target AS result_target,
        s.created_at AS result_start, s.finished_at AS result_finish, l.undo_revision AS linked_frame, l.session_id AS linked_session,
        (SELECT count(*) FROM classic_undo u WHERE u.workspace_id=w.id) AS undo_depth
        FROM classic_workspace w LEFT JOIN classic_sessions s ON s.id=w.completed_session_id LEFT JOIN classic_winning_undo l ON l.workspace_id=w.id WHERE w.singleton=1` },
    { kind: 'all', sql: `SELECT p.* FROM classic_workspace w JOIN classic_workspace_players p ON p.workspace_id=w.id
        WHERE w.singleton=1 ORDER BY p.position` },
] as const;
const lastUndo = { kind: 'first', sql: `SELECT u.* FROM classic_workspace w JOIN classic_undo u ON u.workspace_id=w.id
    WHERE w.singleton=1 ORDER BY u.input_revision DESC LIMIT 1` } as const;
const winningResults = { kind: 'all', sql: `SELECT r.* FROM classic_workspace w JOIN classic_results r
    ON r.session_id=w.completed_session_id WHERE w.singleton=1 ORDER BY r.position` } as const;

export const classicPlayReads = [...classicWorkspaceReads, lastUndo, winningResults] as const;

export function hits(value: unknown): Record<number, number> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid Classic hit counts');
    return Object.fromEntries(Object.entries(value).map(([key, amount]) => {
        const number = count(Number(key), 'hit target', 1);
        if (String(number) !== key) throw new Error('Invalid Classic hit target');
        return [number, count(amount, 'hits')];
    }));
}

export function playerState(encoded: string, maxTarget: number): AroundTheClockState {
    const state: unknown = JSON.parse(encoded);
    if (typeof state !== 'object' || state === null || !('maxTarget' in state) || state.maxTarget !== maxTarget
        || !('isFinished' in state) || typeof state.isFinished !== 'boolean') throw new Error('Invalid Classic checkpoint');
    const row = state as Record<string, unknown>;
    const restored = { maxTarget, currentTarget: count(row.currentTarget, 'target', 1, maxTarget), isFinished: state.isFinished,
        dartsThrown: count(row.dartsThrown, 'darts thrown'), bestStreak: count(row.bestStreak, 'best streak'),
        currentStreak: count(row.currentStreak, 'current streak'), hitsByNumber: hits(row.hitsByNumber) };
    const completed = getCompletedTargetCount(restored);
    const observations = Object.entries(restored.hitsByNumber);
    if (restored.currentStreak > restored.bestStreak || restored.bestStreak > completed
        || completed > restored.dartsThrown || (restored.isFinished && restored.currentTarget !== maxTarget)
        || observations.some(([target, value]) => Number(target) > maxTarget || value !== Number(Number(target) <= completed))
        || observations.filter(([, value]) => value === 1).length !== completed) {
        throw new Error('Contradictory Classic checkpoint');
    }
    return restored;
}

export function decodeClassicWorkspace(revision: number, head: SqlRow | null, rows: SqlRow[], frame: SqlRow | null, results: SqlRow[], legacy = false): ClassicSnapshot {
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
    if (completedSessionId === undefined ? finished.length !== 0 || head.linked_session !== null
        : finished.length !== 1 || winnerPlayerId !== finished[0] || winnerPlayerId !== playerIds[playerIndex] || undoDepth === 0) {
        throw new Error('Invalid Classic result linkage');
    }
    const workspace: ClassicWorkspace = { context: { workspaceId, inputRevision, playerId: playerIds[playerIndex],
        dartSlot: count(head.dart_slot, 'dart slot', 0, 2) }, playerIds, playerIndex, maxTarget,
        createdAt: text(head, 'created_at'), statesByPlayer, undoDepth, completedSessionId, winnerPlayerId };
    if (completedSessionId !== undefined) proveWinningResult(workspace, head, frame, results, legacy);
    return { revision, workspace };
}


function proveWinningResult(workspace: ClassicWorkspace, head: SqlRow, frame: SqlRow | null, results: SqlRow[], legacy: boolean) {
    const { context, completedSessionId, createdAt, maxTarget, playerIndex, playerIds, statesByPlayer } = workspace;
    const { workspaceId, inputRevision, playerId, dartSlot } = context;
    if (!frame || frame.workspace_id !== workspaceId || frame.input_revision !== inputRevision
        || frame.player_id !== playerId || frame.player_index !== playerIndex || frame.dart_slot !== dartSlot
        || !Number.isFinite(Date.parse(text(head, 'result_finish'))) || !Number.isFinite(Date.parse(createdAt))
        || head.result_workspace !== workspaceId || head.result_target !== maxTarget || head.result_start !== createdAt
        || (legacy ? head.history_position !== inputRevision
            : head.linked_session !== completedSessionId || head.linked_frame !== inputRevision)) {
        throw new Error('Invalid Classic winning frame or result');
    }
    reverseClassicFrame(workspace, frame);
    const expected = buildClassicResults(playerIds, statesByPlayer);
    if (results.length !== expected.length || !expected.every((result, index) => {
        const row = results[index];
        return row.session_id === completedSessionId && row.position === index && row.player_id === result.playerId
            && row.completed === +result.completed && row.target_reached === result.targetReached
            && row.darts_thrown === result.dartsThrown && row.best_streak === result.bestStreak
            && JSON.stringify(hits(JSON.parse(text(row, 'hits')))) === JSON.stringify(result.hitsByNumber);
    })) throw new Error('Classic winning result does not match the workspace');
}

/** Prove the legal transition represented by a frame against the current checkpoint. */
export function reverseClassicFrame(workspace: ClassicWorkspace, frame: SqlRow): ClassicWorkspace {
    const { context, playerIds, statesByPlayer, maxTarget } = workspace;
    const playerIndex = count(frame.player_index, 'Undo player index', 0, playerIds.length - 1);
    const dartSlot = count(frame.dart_slot, 'Undo dart slot', 0, 2);
    const actor = playerIds[playerIndex];
    const previous = playerState(text(frame, 'previous_state'), maxTarget);
    const winning = workspace.completedSessionId !== undefined;
    const next = winning ? { playerIndex, dartSlot } : advanceClassicTurn(playerIndex, dartSlot, playerIds.length);
    const actual = JSON.stringify(statesByPlayer[actor]);
    const matches = (hit: boolean) => JSON.stringify(applyAroundTheClockDart(previous, hit)) === actual;
    if (frame.workspace_id !== context.workspaceId || frame.player_id !== actor || previous.isFinished
        || previous.dartsThrown === Number.MAX_SAFE_INTEGER || next.playerIndex !== workspace.playerIndex
        || next.dartSlot !== context.dartSlot || (winning ? !matches(true) : !matches(true) && !matches(false))) {
        throw new Error('Classic Undo frame does not reproduce the checkpoint');
    }
    return { ...workspace, context: { ...context, playerId: actor, dartSlot }, playerIndex,
        statesByPlayer: { ...statesByPlayer, [actor]: previous }, undoDepth: workspace.undoDepth - 1,
        completedSessionId: undefined, winnerPlayerId: undefined };
}

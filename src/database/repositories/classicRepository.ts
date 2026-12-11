
import { advanceClassicTurn, buildClassicResults } from '../../application/classicOperations';
import { applyAroundTheClockDart, createInitialAroundTheClockState, type AroundTheClockState } from '../../engine/aroundTheClock';
import type { AroundTheClockPlayerResult, AroundTheClockSession } from '../../types/domain';
import type { GuardedRunRequest, SqlRow } from '../databaseOwner';
import {
    bindableText, checkedFields, commandFailure, prepareIdentity, readRevision, requiredText, revisionNumber,
    type CommandIdentity, type PreparedIdentity, type CommandAuthority,
} from './commandProtocol';
import { count, matchingPlayers, participants, text, timestamp, write, type PracticeWriteResult } from './practiceSql';

import { classicPlayReads, decodeClassicWorkspace, hits, reverseClassicFrame, undoLimit, type ClassicInputContext, type ClassicWorkspace, type ClassicSnapshot } from './classicWorkspace';
import { reservedHistoryRoot } from './historicalMembership';
import { allocateHistoryPosition, historyPosition } from './historyOrder';
export type { ClassicInputContext, ClassicWorkspace, ClassicSnapshot } from './classicWorkspace';

export type ClassicCommand = CommandIdentity & (
    | { kind: 'start'; workspaceId: string; playerIds: readonly string[]; maxTarget?: number; now: string }
    | { kind: 'dart'; context: ClassicInputContext; hit: boolean; historyId: string; now: string }
    | { kind: 'undo' | 'reset'; context: ClassicInputContext }
);

type Rejection = 'player-not-found' | 'stale-input' | 'already-completed' | 'nothing-to-undo' | 'counter-limit' | 'history-limit' | 'history-id-reserved';
type Result = PracticeWriteResult<ClassicSnapshot, Rejection>;

export interface ClassicRepository {
    listSessions(): Promise<AroundTheClockSession[]>;
    restoreWorkspace(): Promise<ClassicSnapshot>;
    execute(command: ClassicCommand): Promise<Result>;
    recover(command: ClassicCommand, sealed?: boolean): Promise<Result>;
}

export function prepareClassicCommand(input: ClassicCommand) {
    const common = ['kind', 'commandId', 'expectedRevision', 'authorityEpoch'];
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

function plan(command: ReturnType<typeof prepareClassicCommand>['command'], alive: ClassicWorkspace | null,
    undo: SqlRow | null, validPlayers: number, order: SqlRow | null, reservedResult: boolean): GuardedRunRequest[] | Rejection {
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
        const previous = reverseClassicFrame(alive, undo);
        const actor = previous.context.playerId;
        if (alive.completedSessionId !== undefined) {
            writes.push(write('DELETE FROM classic_winning_undo WHERE workspace_id=? AND undo_revision=? AND session_id=?',
                [workspaceId, inputRevision, alive.completedSessionId]));
        }
        writes.push(update(previous.playerIndex, previous.context.dartSlot, null),
            saveState(actor, previous.statesByPlayer[actor]),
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
    if (reservedResult) return 'history-id-reserved';
    const allocation = allocateHistoryPosition('classic', order);
    if (!allocation) return 'history-limit';
    writes.push(allocation.advance, write('INSERT INTO classic_sessions VALUES (?,?,?,?,?,?,?)',
        [command.historyId, workspaceId, alive.maxTarget, alive.createdAt, command.now, playerId, allocation.position]));
    const results = buildClassicResults(alive.playerIds, { ...alive.statesByPlayer, [playerId]: state });
    for (const [position, result] of results.entries()) {
        const { playerId: id, completed, targetReached, dartsThrown, bestStreak, hitsByNumber } = result;
        writes.push(write('INSERT INTO classic_results VALUES (?,?,?,?,?,?,?,?)',
            [command.historyId, id, position, +completed, targetReached, dartsThrown, bestStreak, JSON.stringify(hitsByNumber)]));
    }
    writes.push(update(alive.playerIndex, dartSlot, command.historyId),
        write('INSERT INTO classic_winning_undo VALUES (?,?,?)', [workspaceId, revision, command.historyId]));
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

export function createClassicRepository(authority: CommandAuthority): ClassicRepository {
    const { database } = authority;
    async function reconcile(identity: PreparedIdentity, acknowledged: boolean, cause?: unknown): Promise<Result> {
        try {
            const plannedAt = await authority.captureContinuity();
            const [row, authorityRow, receipts, head, members, undo, results] = await database.transaction([...authority.reads(identity), ...classicPlayReads]);
            const revision = revisionNumber(row);
            const status = authority.observe(identity, revision, authorityRow, receipts, acknowledged);
            if (status?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (status && status.status !== 'committed') return status;
            const snapshot = decodeClassicWorkspace(revision, head, members, undo, results);
            if (status) return { ...status, snapshot };
            return { status: 'retryable', revision, cause };
        } catch (error) { return commandFailure(error); }
    }
    async function process(input: ClassicCommand, recoverOnly = false, sealed = false): Promise<Result> {
        const { identity, command } = prepareClassicCommand(input);
        let statements;
        let plannedAt;
        try {
            plannedAt = await authority.captureContinuity();
            const [row, authorityRow, receipts, head, members, undo, results, order, ...extra] = await database.transaction([
                ...authority.reads(identity), ...classicPlayReads, historyPosition('classic'),
                ...(command.kind === 'start' ? [matchingPlayers(command.playerIds)] : command.kind === 'dart'
                    ? [reservedHistoryRoot('classic_sessions', command.historyId, authority.epoch !== undefined)] : []),
            ]);
            const revision = revisionNumber(row);
            const receipt = authority.observe(identity, revision, authorityRow, receipts, sealed);
            if (receipt?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (receipt && receipt.status !== 'committed') return receipt;
            const snapshot = decodeClassicWorkspace(revision, head, members, undo, results);
            if (receipt) return { ...receipt, snapshot };
            const first = extra[0];
            statements = plan(command, snapshot.workspace, undo, Array.isArray(first) ? first.length : 0, order, Boolean(first && !Array.isArray(first)));
            if (typeof statements === 'string') return { status: 'rejected', reason: statements };
        } catch (error) { return commandFailure(error); }
        if (recoverOnly) return { status: 'retryable', revision: identity.expectedRevision };
        try { await authority.commit(identity, statements, plannedAt); }
        catch (error) {
            const failure = commandFailure(error);
            if (failure.status === 'quarantined') return failure;
            return reconcile(identity, false, error);
        }
        return reconcile(identity, true);
    }

    return {
        async listSessions() {
            const [sessions, rows] = await database.transaction(classicHistoryReads);
            return decodeClassicHistory(sessions, rows);
        },
        async restoreWorkspace() {
            const [row, head, members, undo, results] = await database.transaction([readRevision, ...classicPlayReads]);
            return decodeClassicWorkspace(revisionNumber(row), head, members, undo, results);
        },
        execute: input => process(input),
        recover(input, sealed = false) {
            if (authority.epoch !== undefined) return process(input, true, sealed);
            return reconcile(prepareClassicCommand(input).identity, sealed);
        },
    };
}

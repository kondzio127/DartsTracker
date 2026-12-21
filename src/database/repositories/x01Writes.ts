
import type { GuardedRunRequest, SqlParams } from '../databaseOwner';
import { createX01Match, endX01Turn, recordX01Dart, resolveVisitCompletionPolicy } from '../../application/x01Operations';
import type { X01ApplicationState, X01MatchConfig, X01OperationMetadata } from '../../application/x01Operations';
import { applyDart, createDartThrow, undoLastDart } from '../../engine/x01';
import type { X01LegState } from '../../engine/x01';
import { validateDartLanding } from '../../engine/scoringValidation';
import type { DetailedDartInput } from '../../types/scoring';
import { reverseCheckout, type Checkout } from '../../application/checkoutCorrection';
import type { Match, Visit } from '../../types/domain';
import type { CommandIdentity } from './commandProtocol';
import type { ActiveData, DraftDart, X01InputContext, X01VisitRecord } from './x01Records';

export type X01Command = CommandIdentity & (
    | { kind: 'start-match'; matchId: string; legId: string; now: string; config: X01MatchConfig }
    | ({ kind: 'undo-checkout' } & Checkout)
    | { kind: 'delete-match'; matchId: string }
    | { kind: 'abandon-match'; context: X01InputContext; now: string }
    | { kind: 'record-dart'; context: X01InputContext; input: DetailedDartInput; metadata: X01OperationMetadata }
    | { kind: 'end-visit' | 'confirm-visit'; context: X01InputContext; metadata: X01OperationMetadata }
    /** Darts of one visit, in throw order, optionally followed by its completion. One atomic revision. */
    | { kind: 'record-visit'; context: X01InputContext; darts: DetailedDartInput[]; finish: 'end-visit' | 'confirm-visit' | null; metadata: X01OperationMetadata }
    | { kind: 'undo-dart' | 'reopen-visit' | 'clear-visit' | 'undo-visit'; context: X01InputContext }
);

export type X01Rejection = 'duplicate-match-id' | 'match-not-found' | 'player-not-found'
    | 'stale-input' | 'invalid-dart' | 'visit-not-editable' | 'wrong-completion-policy' | 'unsupported-correction';

type Plan = GuardedRunRequest[] | X01Rejection;
type LegWork = Omit<X01LegState, 'visits'>;

function write(sql: string, params: SqlParams, expectedChanges = 1): GuardedRunRequest {
    return { kind: 'run', sql, params, expectedChanges };
}

function insertLeg(matchId: string, legId: string, sequence: number, leg: LegWork) {
    return write('INSERT INTO x01_legs (match_id, id, sequence, starting_player_id) VALUES (?, ?, ?, ?)',
        [matchId, legId, sequence, leg.playerOrder[0]]);
}

function createWorkspace(matchId: string, legId: string, leg: LegWork, inputRevision: number): GuardedRunRequest[] {
    return [
        write(`INSERT INTO x01_workspace (id, match_id, leg_id, player_id, turn_start_remaining, turn_status, input_revision)
            VALUES (1, ?, ?, ?, ?, ?, ?)`, [matchId, legId, leg.currentPlayerId, leg.turnStartRemaining, leg.turnStatus, inputRevision]),
        write(`INSERT INTO x01_workspace_scores (workspace_id, match_id, player_id, remaining)
            SELECT 1, match_id, player_id, ? FROM x01_match_players WHERE match_id = ?`,
        [leg.startScore, matchId], leg.playerOrder.length),
    ];
}

function discardOpenLeg(active: ActiveData) {
    const { matchId, legId } = active.view.context;
    // The workspace, its scores, draft and unfinished leg's visits cascade together.
    return write('DELETE FROM x01_legs WHERE match_id = ? AND id = ? AND winner_player_id IS NULL', [matchId, legId]);
}

function startMatch(command: Extract<X01Command, {kind: 'start-match'}>, active: ActiveData | null): GuardedRunRequest[] {
    const { match, leg } = createX01Match(command.config, command.matchId, command.now);
    const writes: GuardedRunRequest[] = [];
    if (active) writes.push(...abandonMatch(active, command.now));
    writes.push(write(`INSERT INTO x01_matches (id, start_score, best_of_legs, visit_completion_policy, created_at, status)
        VALUES (?, ?, ?, ?, ?, 'IN_PROGRESS')`,
    [match.id, match.startScore, match.bestOfLegs!, match.visitCompletionPolicy!, match.createdAt]));
    for (const [position, playerId] of match.playerIds.entries()) {
        writes.push(write('INSERT INTO x01_match_players (match_id, player_id, position) VALUES (?, ?, ?)',
            [match.id, playerId, position]));
    }
    writes.push(insertLeg(match.id, command.legId, 1, leg),
        ...createWorkspace(match.id, command.legId, leg, command.expectedRevision + 1));
    return writes;
}

function abandonMatch(active: ActiveData, now: string): GuardedRunRequest[] {
    return [
        write("UPDATE x01_matches SET status = 'ABANDONED', abandoned_at = ? WHERE id = ? AND status = 'IN_PROGRESS'",
            [now, active.view.context.matchId]),
        discardOpenLeg(active),
    ];
}

function updateWorkspace(active: ActiveData, leg: LegWork, inputRevision: number): GuardedRunRequest[] {
    const { matchId, legId, inputRevision: previous } = active.view.context;
    const rows = [write(`UPDATE x01_workspace SET player_id = ?, turn_start_remaining = ?, turn_status = ?, input_revision = ?
        WHERE id = 1 AND match_id = ? AND leg_id = ? AND input_revision = ?`,
    [leg.currentPlayerId, leg.turnStartRemaining, leg.turnStatus, inputRevision, matchId, legId, previous])];
    for (const playerId of leg.playerOrder) {
        const remaining = leg.scoresByPlayer[playerId];
        if (remaining === active.view.leg.scoresByPlayer[playerId]) continue;
        rows.push(write('UPDATE x01_workspace_scores SET remaining = ? WHERE workspace_id = 1 AND match_id = ? AND player_id = ?',
            [remaining, matchId, playerId]));
    }
    return rows;
}

function dartValues(dart: DraftDart): SqlParams {
    const intention = dart.intendedTarget && dart.intendedTarget.kind !== 'unknown' ? JSON.stringify(dart.intendedTarget) : null;
    return [dart.score, dart.segment, dart.multiplier, dart.source, intention];
}

function insertDraft(dart: DraftDart, position: number) {
    return write('INSERT INTO x01_workspace_darts (workspace_id, position, score, segment, multiplier, source, intention) VALUES (1, ?, ?, ?, ?, ?, ?)',
        [position, ...dartValues(dart)]);
}

function clearDraft(count: number): GuardedRunRequest[] {
    return count > 0 ? [write('DELETE FROM x01_workspace_darts WHERE workspace_id = 1', [], count)] : [];
}

function insertVisit(matchId: string, visit: Visit, sequence: number, darts: DraftDart[]): GuardedRunRequest[] {
    const rows = [write(`INSERT INTO x01_visits (match_id, leg_id, id, sequence, player_id, credited_total,
        remaining_before, remaining_after, is_bust, is_checkout, darts_used, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [matchId, visit.legId, visit.id, sequence, visit.playerId, visit.totalScore, visit.remainingBefore,
        visit.remainingAfter, Number(visit.isBust), Number(visit.isCheckout), darts.length, visit.createdAt])];
    for (const [index, dart] of darts.entries()) {
        rows.push(write(`INSERT INTO x01_visit_darts (match_id, leg_id, visit_id, position, score, segment, multiplier, source, intention)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [matchId, visit.legId, visit.id, index + 1, ...dartValues(dart)]));
    }
    return rows;
}

type ScoringCommand = Extract<X01Command, { metadata: X01OperationMetadata }>;

function score(command: ScoringCommand, active: ActiveData, nextVisitSequence: number): Plan {
    const { context, draft, leg, match, legWinsByPlayer } = active.view;
    const policy = resolveVisitCompletionPolicy(match.visitCompletionPolicy);
    if ((command.kind === 'end-visit' || command.kind === 'confirm-visit') && (command.kind === 'confirm-visit') !== (policy === 'manual')) {
        return 'wrong-completion-policy';
    }
    // The pure engine evaluates the current visit. Completed leg headers are
    // enough to count wins. Individual historical visits are read on demand.
    const state: X01ApplicationState = {
        matches: [], currentMatch: { ...match, legs: active.archivedLegs, legWinsByPlayer },
        currentLegId: context.legId, currentLegState: { ...leg, visits: [] }, currentLegWins: legWinsByPlayer,
    };
    const inputRevision = command.expectedRevision + 1;
    const darts = [...draft];
    // A visit command applies each dart with the same rule as record-dart, in order.
    const inputs = command.kind === 'record-dart' ? [command.input] : command.kind === 'record-visit' ? command.darts : [];
    const finish = command.kind === 'record-visit' ? command.finish : command.kind === 'record-dart' ? null : command.kind;
    if (finish && (finish === 'confirm-visit') !== (policy === 'manual')) return 'wrong-completion-policy';
    let result: ReturnType<typeof recordX01Dart> = { state, outcome: 'unchanged', matchFinished: false };
    let current = state;
    for (const [index, input] of inputs.entries()) {
        result = recordX01Dart(current, context.legId, input, command.metadata);
        if (result.outcome === 'invalid-input') return 'invalid-dart';
        if (result.outcome === 'stale-leg') return 'stale-input';
        if (result.outcome === 'unchanged') return 'visit-not-editable';
        // Only the final dart of a visit command may complete it.
        if (result.outcome !== 'dart-recorded' && (index < inputs.length - 1 || finish)) return 'visit-not-editable';
        const { landing, source, intendedTarget } = input;
        const dart = landing.kind === 'miss' ? createDartThrow(0, 1)
            : createDartThrow(landing.kind === 'bull' ? 25 : landing.segment, landing.multiplier);
        darts.push({ ...dart, source, intendedTarget });
        current = result.state;
    }
    if (finish) result = endX01Turn(current, context.legId, command.metadata);
    if (result.outcome === 'unchanged') return 'visit-not-editable';
    if (result.outcome === 'invalid-input') return 'invalid-dart';
    if (result.outcome === 'stale-leg') return 'stale-input';
    const nextLeg = result.state.currentLegState;
    if (result.outcome === 'dart-recorded') {
        const added = darts.slice(draft.length).map((dart, index) => insertDraft(dart, draft.length + index + 1));
        return [...added, ...updateWorkspace(active, nextLeg!, inputRevision)];
    }
    if (result.outcome === 'visit-completed') {
        return [...insertVisit(match.id, nextLeg!.visits[0], nextVisitSequence, darts),
            ...clearDraft(draft.length), ...updateWorkspace(active, nextLeg!, inputRevision)];
    }
    const completed = result.state.matches[0].legs.find(item => item.id === context.legId)!;
    const rows = [...insertVisit(match.id, completed.visits[0], nextVisitSequence, darts),
        write('UPDATE x01_legs SET winner_player_id = ? WHERE match_id = ? AND id = ? AND winner_player_id IS NULL',
            [completed.winnerPlayerId!, match.id, context.legId]),
        write('DELETE FROM x01_workspace WHERE id = 1 AND match_id = ? AND leg_id = ?', [match.id, context.legId])];
    if (result.matchFinished) {
        rows.push(write("UPDATE x01_matches SET status = 'COMPLETED', finished_at = ? WHERE id = ? AND status = 'IN_PROGRESS'",
            [command.metadata.now, match.id]));
    } else {
        const nextId = result.state.currentLegId!;
        rows.push(insertLeg(match.id, nextId, active.legSequence + 1, nextLeg!),
            ...createWorkspace(match.id, nextId, nextLeg!, inputRevision));
    }
    return rows;
}

interface CorrectionEvidence {
    record: X01VisitRecord;
    previousRemaining: number;
}

function restoredDraft(active: ActiveData, latest: CorrectionEvidence): { draft: DraftDart[]; leg: X01LegState } | undefined {
    const { visit, darts, dartsUsed } = latest.record;
    if (!dartsUsed || dartsUsed !== darts.length || visit.isCheckout
        || visit.remainingBefore !== latest.previousRemaining || visit.remainingBefore < 1) return;
    const draft: DraftDart[] = [];
    const { leg } = active.view;
    const previousPlayer = leg.playerOrder.indexOf(visit.playerId);
    const nextPlayer = leg.playerOrder[(previousPlayer + 1) % leg.playerOrder.length];
    if (previousPlayer < 0 || leg.currentPlayerId !== nextPlayer
        || leg.turnStartRemaining !== leg.scoresByPlayer[nextPlayer]) return;
    let restored: X01LegState = { ...leg, visits: [], currentPlayerId: visit.playerId, turnDarts: [], turnStatus: 'IN_PROGRESS',
        turnStartRemaining: visit.remainingBefore, scoresByPlayer: { ...leg.scoresByPlayer, [visit.playerId]: visit.remainingBefore } };
    for (const [index, dart] of darts.entries()) {
        if (dart.position !== index + 1 || dart.segment === null || dart.multiplier === null || dart.unparsedIntention !== undefined) return;
        const { segment, multiplier } = dart;
        const landing = segment === 0 && multiplier === 1 ? { kind: 'miss' }
            : segment === 25 ? { kind: 'bull', multiplier } : { kind: 'number', segment, multiplier };
        if (!validateDartLanding(landing).valid) return;
        const actual = createDartThrow(segment, multiplier);
        if (dart.score !== actual.score) return;
        const next = applyDart(restored, actual);
        if (next === restored) return;
        restored = next;
        draft.push({ ...actual, source: dart.source, intendedTarget: dart.intendedTarget });
    }
    const credited = visit.isBust ? 0 : draft.reduce((sum, dart) => sum + dart.score, 0);
    if (restored.turnStatus !== (visit.isBust ? 'BUST' : 'IN_PROGRESS') || credited !== visit.totalScore
        || leg.scoresByPlayer[visit.playerId] !== visit.remainingAfter
        || restored.scoresByPlayer[visit.playerId] !== visit.remainingAfter) return;
    return { draft, leg: restored };
}

function correction(command: Extract<X01Command, {kind: 'undo-dart' | 'reopen-visit' | 'clear-visit' | 'undo-visit'}>,
    active: ActiveData, latest: CorrectionEvidence | null): Plan {
    const { context, leg, draft } = active.view;
    const inputRevision = command.expectedRevision + 1;
    const whole = command.kind === 'clear-visit';
    if (command.kind === 'undo-visit') {
        if (draft.length || !latest) return 'visit-not-editable';
        const restored = restoredDraft(active, latest);
        if (!restored || !restored.draft.length) return 'unsupported-correction';
        const rows = [write('DELETE FROM x01_visits WHERE match_id = ? AND leg_id = ? AND id = ?',
            [context.matchId, context.legId, latest.record.visit.id])];
        const next = undoLastDart(restored.leg);
        rows.push(...restored.draft.slice(0, -1).map((dart, index) => insertDraft(dart, index + 1)).flat());
        return [...rows, ...updateWorkspace(active, next, inputRevision)];
    }
    if (draft.length) {
        if (command.kind === 'reopen-visit') return 'visit-not-editable';
        let next = undoLastDart({ ...leg, visits: [] });
        if (whole) for (let index = 1; index < draft.length; index++) next = undoLastDart(next);
        const rows = whole ? clearDraft(draft.length)
            : [write('DELETE FROM x01_workspace_darts WHERE workspace_id = 1 AND position = ?', [draft.length])];
        return [...rows, ...updateWorkspace(active, next, inputRevision)];
    }
    if (!latest) return 'visit-not-editable';
    const restored = restoredDraft(active, latest);
    if (!restored) return 'unsupported-correction';
    const rows = [write('DELETE FROM x01_visits WHERE match_id = ? AND leg_id = ? AND id = ?',
        [context.matchId, context.legId, latest.record.visit.id])];
    let next = restored.leg;
    if (whole) for (const _dart of restored.draft) next = undoLastDart(next);
    else rows.push(...restored.draft.map((dart, index) => insertDraft(dart, index + 1)));
    return [...rows, ...updateWorkspace(active, next, inputRevision)];
}

interface PlanEvidence {
    checkout?: { match: Match; finish: X01VisitRecord; nextLegId: string };
    targetExists: boolean;
    participantCount: number;
    latestSequence: number;
    correction: CorrectionEvidence | null;
}

export function planX01(command: X01Command, active: ActiveData | null, evidence: PlanEvidence): Plan {
    const { targetExists, participantCount, latestSequence } = evidence;
    if (command.kind === 'undo-checkout') {
        const proof = evidence.checkout;
        if (!proof || (command.final ? !!active : !active || active.view.context.matchId !== command.matchId
            || active.view.context.legId !== proof.nextLegId || active.view.draft.length
            || active.view.context.inputRevision !== command.expectedRevision)) return 'stale-input';
        const { matchId, legId, visitId } = command;
        const restored = reverseCheckout(proof.match, command);
        const { darts, dartsUsed } = proof.finish;
        if (!restored || darts.length !== dartsUsed || darts.some((d, i) =>
            d.position !== i + 1 || d.unparsedIntention !== undefined || !d.source)) return 'unsupported-correction';
        const leg = restored.currentLegState;
        const rows = active ? [discardOpenLeg(active)] : [
            write("UPDATE x01_matches SET status = 'IN_PROGRESS', finished_at = NULL WHERE id = ? AND status = 'COMPLETED'", [matchId])];
        rows.push(write('DELETE FROM x01_visits WHERE match_id = ? AND leg_id = ? AND id = ? AND is_checkout = 1',
            [matchId, legId, visitId]),
            write('UPDATE x01_legs SET winner_player_id = NULL WHERE match_id = ? AND id = ? AND winner_player_id = ?',
                [matchId, legId, leg.currentPlayerId]),
            ...createWorkspace(matchId, legId, leg, command.expectedRevision + 1));
        for (const player of leg.playerOrder) {
            const balance = leg.scoresByPlayer[player];
            if (balance !== leg.startScore) rows.push(write(
                'UPDATE x01_workspace_scores SET remaining = ? WHERE workspace_id = 1 AND match_id = ? AND player_id = ?',
                [balance, matchId, player]));
        }
        leg.turnDarts.forEach((dart, i) => rows.push(insertDraft({ ...dart, source: darts[i].source,
            intendedTarget: darts[i].intendedTarget }, i + 1)));
        return rows;
    }
    if (command.kind === 'start-match') {
        if (targetExists) return 'duplicate-match-id';
        if (participantCount !== command.config.playerIds.length) return 'player-not-found';
        return startMatch(command, active);
    }
    if (command.kind === 'delete-match') {
        return targetExists ? [write('DELETE FROM x01_matches WHERE id = ?', [command.matchId])] : 'match-not-found';
    }
    const current = active?.view.context;
    const input = command.context;
    if (!active || !current || current.matchId !== input.matchId || current.legId !== input.legId
        || current.playerId !== input.playerId || current.inputRevision !== input.inputRevision) return 'stale-input';
    if (command.kind === 'abandon-match') return abandonMatch(active, command.now);
    if ('metadata' in command) return score(command, active, latestSequence + 1);
    return correction(command, active, evidence.correction);
}

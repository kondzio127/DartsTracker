import type { Match } from '../types/domain';
import { applyDart, createDartThrow, createInitialLegState, undoLastDart } from '../engine/x01';
import { validateDartLanding } from '../engine/scoringValidation';

/** In-memory only. Never infer an editing opportunity from History or hydration. */
export type Checkout = { matchId: string; legId: string; visitId: string; final: boolean };

export function checkoutOf(match?: Match): Checkout | undefined {
    const leg = match?.legs[match.legs.length - 1];
    const visit = leg?.visits[leg.visits.length - 1];
    if (!match || !leg || !visit?.isCheckout || visit.playerId !== leg.winnerPlayerId) return;
    return { matchId: match.id, legId: leg.id, visitId: visit.id, final: match.status === 'COMPLETED' };
}

/** Reconstruct the open leg from credited balances and replay only the winning turn. */
export function reverseCheckout(match: Match, expected: Checkout) {
    const actual = checkoutOf(match);
    if (!actual || actual.matchId !== expected.matchId || actual.legId !== expected.legId
        || actual.visitId !== expected.visitId || actual.final !== expected.final
        || match.status !== (expected.final ? 'COMPLETED' : 'IN_PROGRESS')) return;
    const last = match.legs[match.legs.length - 1];
    const finish = last.visits[last.visits.length - 1];
    const start = match.playerIds.indexOf(last.startingPlayerId);
    if (start < 0 || last.sequence !== match.legs.length || finish.isBust || finish.remainingAfter !== 0
        || finish.totalScore !== finish.remainingBefore || !finish.scores.length || finish.scores.length > 3) return;
    const order = [...match.playerIds.slice(start), ...match.playerIds.slice(0, start)];
    let leg = createInitialLegState(order, match.startScore);
    leg.visits = last.visits.slice(0, -1);
    for (const [i, visit] of leg.visits.entries()) {
        if (visit.isCheckout || visit.playerId !== order[i % order.length]
            || visit.remainingBefore !== leg.scoresByPlayer[visit.playerId] || visit.remainingAfter < 2) return;
        leg.scoresByPlayer[visit.playerId] = visit.remainingAfter;
    }
    if (finish.playerId !== order[leg.visits.length % order.length]
        || finish.remainingBefore !== leg.scoresByPlayer[finish.playerId]) return;
    leg.currentPlayerId = finish.playerId;
    leg.turnStartRemaining = finish.remainingBefore;
    for (let i = 0; i < finish.scores.length; i++) {
        const segment = finish.segments?.[i], multiplier = finish.multipliers?.[i];
        if (segment == null || !multiplier || leg.turnStatus !== 'IN_PROGRESS') return;
        const landing = segment === 0 && multiplier === 1 ? { kind: 'miss' }
            : segment === 25 ? { kind: 'bull', multiplier } : { kind: 'number', segment, multiplier };
        if (!validateDartLanding(landing).valid) return;
        const dart = createDartThrow(segment, multiplier);
        if (dart.score !== finish.scores[i]) return;
        leg = applyDart(leg, dart);
    }
    if (leg.turnStatus !== 'CHECKOUT') return;
    const legs = match.legs.slice(0, -1);
    const wins: Record<string, number> = Object.fromEntries(order.map(id => [id, 0]));
    const needed = Math.floor((match.bestOfLegs ?? 1) / 2) + 1;
    for (const prior of legs) {
        if (!prior.winnerPlayerId || !order.includes(prior.winnerPlayerId) || ++wins[prior.winnerPlayerId] >= needed) return;
    }
    if ((wins[finish.playerId] + 1 === needed) !== expected.final) return;
    const currentMatch: Match = { ...match, legs, legWinsByPlayer: wins, status: 'IN_PROGRESS', finishedAt: undefined };
    return { currentMatch, currentLegState: undoLastDart(leg), currentLegId: last.id, currentLegWins: wins };
}

export type ScoringView = {
    method: 'keypad' | 'dartboard';
    mode: import('../engine/dartboardSelection').DartboardInputMode;
    highlightTarget: boolean;
};

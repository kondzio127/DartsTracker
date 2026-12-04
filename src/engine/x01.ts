import { Visit, DartMultiplier } from '../types/domain';

/**
 * A single dart throw in the current turn.
 * segment:
 *  - 0 = miss
 *  - 1..20 = board number
 *  - 25 = bull area
 */
export interface DartThrow {
    segment: number;
    multiplier: DartMultiplier;
    score: number;
}

export type TurnStatus = 'IN_PROGRESS' | 'BUST' | 'CHECKOUT';

export interface X01LegState {
    startScore: number;
    playerOrder: string[];
    scoresByPlayer: Record<string, number>;
    currentPlayerId: string;
    visits: Visit[];
    winnerPlayerId?: string;

    /**
     * Current editable turn.
     * turnStartRemaining = score before this player's current turn started.
     * turnDarts = darts entered so far this turn.
     */
    turnStartRemaining: number;
    turnDarts: DartThrow[];
    turnStatus: TurnStatus;
}

const uuid = () => Math.random().toString(36).slice(2);

/**
 * Convert a board segment + multiplier into the numerical score.
 */
export function computeDartScore(segment: number, multiplier: DartMultiplier): number {
    if (segment <= 0) return 0;

    // bull rules
    if (segment === 25) {
        if (multiplier === 2) return 50;
        return 25;
    }

    return segment * multiplier;
}

export function createDartThrow(segment: number, multiplier: DartMultiplier): DartThrow {
    return {
        segment,
        multiplier,
        score: computeDartScore(segment, multiplier),
    };
}

function isDoubleOut(dart: DartThrow): boolean {
    if (dart.segment === 25) return dart.multiplier === 2; // bull finish
    return dart.multiplier === 2;
}

function nextPlayerId(legState: X01LegState, playerId: string): string {
    const idx = legState.playerOrder.indexOf(playerId);
    const nextIdx = (idx + 1) % legState.playerOrder.length;
    return legState.playerOrder[nextIdx];
}

/**
 * Evaluate the current turn so far.
 * This is used both when:
 * - adding a dart
 * - undoing a dart
 */
function evaluateTurn(startRemaining: number, turnDarts: DartThrow[]): { remainingAfter: number; turnStatus: TurnStatus } {
    if (turnDarts.length === 0) {
        return {
            remainingAfter: startRemaining,
            turnStatus: 'IN_PROGRESS',
        };
    }

    const totalAttempted = turnDarts.reduce((sum, d) => sum + d.score, 0);
    let remaining = startRemaining - totalAttempted;

    // Bust if below 0 or exactly 1
    if (remaining < 0 || remaining === 1) {
        return {
            remainingAfter: startRemaining,
            turnStatus: 'BUST',
        };
    }

    // On 0 you must finish on a double/bull
    if (remaining === 0) {
        const lastDart = turnDarts[turnDarts.length - 1];
        if (isDoubleOut(lastDart)) {
            return {
                remainingAfter: 0,
                turnStatus: 'CHECKOUT',
            };
        }

        // Not finished on a double -> bust
        return {
            remainingAfter: startRemaining,
            turnStatus: 'BUST',
        };
    }

    return {
        remainingAfter: remaining,
        turnStatus: 'IN_PROGRESS',
    };
}

export function createInitialLegState(playerOrder: string[], startScore: number): X01LegState {
    const scoresByPlayer: Record<string, number> = {};
    for (const pid of playerOrder) {
        scoresByPlayer[pid] = startScore;
    }

    return {
        startScore,
        playerOrder,
        scoresByPlayer,
        currentPlayerId: playerOrder[0],
        visits: [],
        winnerPlayerId: undefined,
        turnStartRemaining: startScore,
        turnDarts: [],
        turnStatus: 'IN_PROGRESS',
    };
}

/**
 * Add a dart to the current turn, but DO NOT commit the turn yet.
 * The store decides when to commit:
 * - after 3 darts
 * - on bust
 * - on checkout
 */
export function applyDart(legState: X01LegState, dart: DartThrow): X01LegState {
    if (legState.winnerPlayerId) return legState;
    if (legState.turnStatus !== 'IN_PROGRESS') return legState;
    if (legState.turnDarts.length >= 3) return legState;

    const playerId = legState.currentPlayerId;
    const nextTurnDarts = [...legState.turnDarts, dart];
    const evaluated = evaluateTurn(legState.turnStartRemaining, nextTurnDarts);

    return {
        ...legState,
        turnDarts: nextTurnDarts,
        turnStatus: evaluated.turnStatus,
        scoresByPlayer: {
            ...legState.scoresByPlayer,
            [playerId]: evaluated.remainingAfter,
        },
    };
}

/**
 * Undo the last dart in the current editable turn.
 */
export function undoLastDart(legState: X01LegState): X01LegState {
    if (legState.winnerPlayerId) return legState;
    if (legState.turnDarts.length === 0) return legState;

    const playerId = legState.currentPlayerId;
    const nextTurnDarts = legState.turnDarts.slice(0, -1);
    const evaluated = evaluateTurn(legState.turnStartRemaining, nextTurnDarts);

    return {
        ...legState,
        turnDarts: nextTurnDarts,
        turnStatus: evaluated.turnStatus,
        scoresByPlayer: {
            ...legState.scoresByPlayer,
            [playerId]: evaluated.remainingAfter,
        },
    };
}

export function commitTurn(
    legState: X01LegState,
    metadata?: { id: string; createdAt: string }
): { legState: X01LegState; committedVisit?: Visit } {
    if (legState.winnerPlayerId) {
        return { legState };
    }

    // Nothing to commit
    if (legState.turnDarts.length === 0) {
        return { legState };
    }

    const playerId = legState.currentPlayerId;
    const evaluated = evaluateTurn(legState.turnStartRemaining, legState.turnDarts);

    const isBust = evaluated.turnStatus === 'BUST';
    const isCheckout = evaluated.turnStatus === 'CHECKOUT';

    const rawScores = legState.turnDarts.map(d => d.score);
    const totalScore = isBust ? 0 : rawScores.reduce((sum, s) => sum + s, 0);

    const visit: Visit = {
        id: metadata?.id ?? uuid(),
        legId: 'LEG_TEMP',
        playerId,
        scores: rawScores,
        totalScore,
        remainingBefore: legState.turnStartRemaining,
        remainingAfter: evaluated.remainingAfter,
        isBust,
        isCheckout,
        createdAt: metadata?.createdAt ?? new Date().toISOString(),
        segments: legState.turnDarts.map(d => d.segment),
        multipliers: legState.turnDarts.map(d => d.multiplier),
    };

    const updatedVisits = [...legState.visits, visit];
    const updatedScoresByPlayer = {
        ...legState.scoresByPlayer,
        [playerId]: evaluated.remainingAfter,
    };

    // Checkout -> leg ends immediately
    if (isCheckout) {
        return {
            committedVisit: visit,
            legState: {
                ...legState,
                visits: updatedVisits,
                scoresByPlayer: updatedScoresByPlayer,
                winnerPlayerId: playerId,
                turnDarts: [],
                turnStatus: 'IN_PROGRESS',
            },
        };
    }

    // Otherwise rotate to next player
    const nextPlayer = nextPlayerId(legState, playerId);

    return {
        committedVisit: visit,
        legState: {
            ...legState,
            visits: updatedVisits,
            scoresByPlayer: updatedScoresByPlayer,
            currentPlayerId: nextPlayer,
            turnStartRemaining: updatedScoresByPlayer[nextPlayer],
            turnDarts: [],
            turnStatus: 'IN_PROGRESS',
        },
    };
}

/**
 * End turn early (used if player throws only 1 or 2 darts and wants to stop).
 */
export function endTurn(legState: X01LegState): { legState: X01LegState; committedVisit?: Visit } {
    return commitTurn(legState);
}

export function getLegAverage(legState: X01LegState, playerId: string): number {
    const visits = legState.visits.filter(v => v.playerId === playerId);
    if (visits.length === 0) return 0;

    const totalScored = visits.reduce((sum, v) => sum + (v.totalScore ?? 0), 0);
    const dartsThrown = visits.reduce((sum, v) => {
        const len = Array.isArray(v.scores) && v.scores.length > 0 ? v.scores.length : 3;
        return sum + len;
    }, 0);

    if (dartsThrown === 0) return 0;
    return (totalScored / dartsThrown) * 3;
}

export { getCheckoutAdvice, isCheckoutReachable } from './x01Recommendations';
export type { CheckoutAdvice } from './x01Recommendations';

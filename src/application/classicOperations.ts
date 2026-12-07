
import { getCompletedTargetCount, type AroundTheClockState } from '../engine/aroundTheClock';
import type { AroundTheClockPlayerResult } from '../types/domain';

export function advanceClassicTurn(playerIndex: number, dartSlot: number, playerCount: number) {
    const nextSlot = dartSlot + 1;
    return nextSlot >= 3 ? { playerIndex: (playerIndex + 1) % playerCount, dartSlot: 0 }
        : { playerIndex, dartSlot: nextSlot };
}

export function buildClassicResults(playerIds: readonly string[], states: Record<string, AroundTheClockState>): AroundTheClockPlayerResult[] {
    return playerIds.flatMap(playerId => {
        const state = states[playerId];
        return state ? [{
            playerId, completed: state.isFinished, targetReached: getCompletedTargetCount(state), dartsThrown: state.dartsThrown,
            bestStreak: state.bestStreak, hitsByNumber: { ...state.hitsByNumber },
        }] : [];
    });
}

import { readPractice } from './practiceOperations';
import type { useGameStore } from '../store/gameStore';

type State = ReturnType<typeof useGameStore.getState>;

export function overview(state: State) {
    const practice = readPractice(state.practice);
    const hidden = state.players.filter(p => p.isHidden).length;
    const completed = state.matches.filter(m => m.status === 'COMPLETED');
    const active = !!state.currentMatch || !!practice.data?.current ||
        (!!state.aroundTheClockPlayerIds.length && !state.aroundTheClockWinnerPlayerId);
    return {
        'Visible players': state.players.length - hidden,
        'Hidden players': hidden,
        'Completed matches': completed.length,
        'Legs in completed matches': completed.reduce((sum, m) => sum + m.legs.length, 0),
        'Classic results': state.aroundTheClockSessions.length,
        'Standard sessions in history': practice.writable ? practice.data?.history.length : undefined,
        'Unfinished play': active ? 'Yes' : practice.writable ? 'No' : undefined,
    };
}

function fields<T, K extends keyof T>(row: T, ...keys: K[]) {
    return Object.fromEntries(keys.map(key => [key, row[key]]));
}

export function historyJSON(state: State) {
    const practice = readPractice(state.practice);
    if (!practice.data || !practice.writable) throw Error('Practice history unavailable');
    return JSON.stringify({
        format: 'DartsTracker gameplay history',
        version: 1,
        exportedAt: new Date().toISOString(),
        scope: 'All players and concluded games only. Excludes active and paused play.',
        definitions: {
            visits: 'Bust credit is zero. Scores are per dart. Legacy segment details may be inferred. X01 input source and intended targets may be unavailable.',
            practice: 'Reported outcomes describe target success only. Missing observations are unknown.',
        },
        players: state.players.map(p => fields(p, 'id', 'name', 'nickname', 'flag', 'isHidden', 'createdAt')),
        matches: state.matches.filter(m => m.status === 'COMPLETED' || m.status === 'ABANDONED').map(m => ({
            ...fields(m, 'id', 'mode', 'startScore', 'bestOfLegs', 'bestOfSets', 'visitCompletionPolicy',
                'createdAt', 'status', 'finishedAt', 'abandonedAt', 'playerIds', 'legWinsByPlayer'),
            legs: m.legs.map(l => ({
                ...fields(l, 'id', 'matchId', 'sequence', 'startingPlayerId', 'winnerPlayerId'),
                visits: l.visits.map(v => fields(v, 'id', 'legId', 'playerId', 'scores', 'segments', 'multipliers',
                    'totalScore', 'remainingBefore', 'remainingAfter', 'isBust', 'isCheckout', 'createdAt')),
            })),
        })),
        classic: state.aroundTheClockSessions.map(s => ({
            ...fields(s, 'id', 'playerIds', 'winnerPlayerId', 'createdAt', 'finishedAt', 'maxTarget'),
            results: s.results.map(r => fields(r, 'playerId', 'completed', 'targetReached', 'dartsThrown', 'bestStreak', 'hitsByNumber')),
        })),
        standard: practice.data.history.map(s => ({
            ...fields(s, 'id', 'mode', 'rulesRevision', 'status', 'createdAt', 'playerIds'),
            endedAt: 'endedAt' in s ? s.endedAt : undefined,
            winnerPlayerId: 'winnerPlayerId' in s ? s.winnerPlayerId : undefined,
            attempts: s.attempts.map(({ ordinal, playerId, input }) => {
                const intendedTarget = fields(input.intendedTarget, 'kind', 'segment');
                if (input.kind === 'reported-outcome') {
                    return { ordinal, playerId, input: { kind: input.kind, outcome: input.outcome, intendedTarget } };
                }
                const landing = input.landing;
                return { ordinal, playerId, input: {
                    kind: input.kind, source: input.source, intendedTarget,
                    landing: {
                        kind: landing.kind,
                        segment: landing.kind === 'number' ? landing.segment : undefined,
                        multiplier: landing.kind === 'miss' ? undefined : landing.multiplier,
                    },
                } };
            }),
        })),
    });
}

export async function exportHistory(read: () => Promise<State | undefined>, deliver: (json: string) => Promise<string>) {
    try {
        const state = await read();
        if (!state) return 'Waiting for verified gameplay. Finish any pending save or recovery, then retry.';
        return await deliver(historyJSON(state));
    } catch {
        return 'Could not export gameplay. Check that history is available and try again.';
    }
}

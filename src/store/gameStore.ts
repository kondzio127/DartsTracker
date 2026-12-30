// src/store/gameStore.ts
import { create } from 'zustand';
import type { Mutate, StateCreator, StoreApi } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { persist, createJSONStorage } from 'zustand/middleware';

import {
    Player,
    Match,
    AroundTheClockSession,
    DartMultiplier,
    X01VisitCompletionPolicy,
} from '../types/domain';
import {
    X01LegState,
    undoLastDart,
} from '../engine/x01';
import {
    AroundTheClockState,
    createInitialAroundTheClockState,
    applyAroundTheClockDart,
    cloneAroundTheClockState,
} from '../engine/aroundTheClock';

import { completeX01LegIfNeeded, createX01Match, endX01Turn, recordX01Dart, resolveVisitCompletionPolicy, X01OperationResult } from '../application/x01Operations';
import type { X01ApplicationState } from '../application/x01Operations';
import type { BoardNumber, DetailedDartInput } from '../types/scoring';
import { checkoutOf, reverseCheckout, type Checkout } from '../application/checkoutCorrection';
import { createX01Confirmation } from './x01Confirmation';
import { advanceClassicTurn, buildClassicResults } from '../application/classicOperations';
import { changePractice, readPractice, recordPracticeAttempt } from '../application/practiceOperations';
import type { PracticeCommand, PracticeInputContext } from '../application/practiceOperations';
import type { PracticeObservation } from '../types/practice';
import { acknowledgePracticeWrite, getPracticeSaveStatus, trackPracticeWrite } from './practiceSaveStatus';

const uuid = () => Math.random().toString(36).slice(2);
const gameStorageKey = 'darts-tracker-store-v1';
const gameStorageVersion = 4;
const operationMetadata = () => ({ visitId: uuid(), nextLegId: uuid(), now: new Date().toISOString() });

/** In-memory identity of the editable visit as displayed when input begins. */
export type X01InputContext = Readonly<{
    matchId: string;
    legId: string;
    playerId: string;
    legSnapshot: X01LegState;
    /** One physical gesture. A gesture may land before the previous dart renders. */
    gesture?: object;
}>;

export type X01InputResult = X01OperationResult | {
    state: X01ApplicationState;
    outcome: 'stale-visit';
    matchFinished: false;
    matchId?: undefined;
};

function staleInput(state: X01ApplicationState, context: X01InputContext): X01InputResult | undefined {
    if (state.currentLegId !== context.legId) return { state, outcome: 'stale-leg', matchFinished: false };
    if (state.currentMatch?.id !== context.matchId || state.currentLegState !== context.legSnapshot
        || state.currentLegState?.currentPlayerId !== context.playerId) {
        return { state, outcome: 'stale-visit', matchFinished: false };
    }
}

function inferRemainingBefore(v: any): number {
    if (typeof v?.remainingBefore === 'number') return v.remainingBefore;
    const total = typeof v?.totalScore === 'number' ? v.totalScore : 0;
    const after = typeof v?.remainingAfter === 'number' ? v.remainingAfter : 0;
    return v?.isBust ? after : after + total;
}

function inferDartFromScore(score: number) {
    if (score === 50) return { segment: 25, multiplier: 2 as const, score: 50 };
    if (score === 25) return { segment: 25, multiplier: 1 as const, score: 25 };
    if (score === 0) return { segment: 0, multiplier: 1 as const, score: 0 };

    if (score % 3 === 0) {
        const seg = score / 3;
        if (seg >= 1 && seg <= 20) return { segment: seg, multiplier: 3 as const, score };
    }
    if (score % 2 === 0) {
        const seg = score / 2;
        if (seg >= 1 && seg <= 20) return { segment: seg, multiplier: 2 as const, score };
    }
    if (score >= 1 && score <= 20) return { segment: score, multiplier: 1 as const, score };

    return { segment: 0, multiplier: 1 as const, score: 0 };
}

interface AroundTheClockUndoSnapshot {
    statesByPlayer: Record<string, AroundTheClockState>;
    currentPlayerIndex: number;
    dartInTurn: number;
    winnerPlayerId?: string;
    sessionsLength: number;
}

function cloneAroundTheClockStates(
    states: Record<string, AroundTheClockState>
): Record<string, AroundTheClockState> {
    const cloned: Record<string, AroundTheClockState> = {};

    for (const [playerId, state] of Object.entries(states)) {
        cloned[playerId] = cloneAroundTheClockState(state);
    }

    return cloned;
}

interface GameState {
    players: Player[];
    matches: Match[];

    currentMatch?: Match;
    currentLegState?: X01LegState;
    currentLegId?: string;
    currentLegWins: Record<string, number>;

    aroundTheClockStatesByPlayer: Record<string, AroundTheClockState>;
    aroundTheClockSessions: AroundTheClockSession[];
    aroundTheClockPlayerIds: string[];
    aroundTheClockCurrentPlayerIndex: number;
    aroundTheClockDartInTurn: number;
    aroundTheClockStartedAt?: string;
    aroundTheClockWinnerPlayerId?: string;
    aroundTheClockUndoStack: AroundTheClockUndoSnapshot[];
    /** Keep the raw value intact so unrelated saves round-trip unsupported practice data. */
    practice?: unknown;

    addPlayer: (name: string, nickname?: string, flag?: string) => Player | undefined;
    updatePlayer: (playerId: string, updates: Partial<Omit<Player, 'id' | 'createdAt'>>) => void;
    togglePlayerHidden: (playerId: string) => void;

    startMatch: (config: { playerIds: string[]; startScore: number; bestOfLegs?: number; visitCompletionPolicy?: X01VisitCompletionPolicy }) => void;
    abandonMatch: () => void;
    deleteMatch: (matchId: string) => void;

    addDart: (segment: number, multiplier: DartMultiplier, expectedLegId?: string) => X01OperationResult;
    checkout?: Checkout;
    dismissCheckout: (checkout: Checkout) => void;
    undoCheckout: (checkout: Checkout) => Promise<boolean>;
    recordDetailedDart: (input: DetailedDartInput, context: X01InputContext) => X01InputResult | Promise<X01InputResult | undefined>;
    undoDart: (context?: X01InputContext, wholeVisit?: boolean) => void;
    endTurn: (expectedLegId: string, context?: X01InputContext) => X01InputResult;
    confirmX01Visit: (context: X01InputContext) => Promise<X01OperationResult | undefined>;
    checkX01Confirmation: () => Promise<X01OperationResult | undefined>;

    finishLegIfNeeded: () => { matchFinished: boolean; matchId?: string };

    startAroundTheClock: (playerIds: string[], maxTarget?: number) => void;
    registerAroundTheClockDart: (hit: boolean) => void;
    undoAroundTheClockDart: () => void;
    resetAroundTheClock: () => void;
    changePractice: (command: PracticeCommand) => boolean;
    recordPracticeAttempt: (context: PracticeInputContext, input: PracticeObservation) => ReturnType<typeof recordPracticeAttempt>;
    retryPracticeSave: () => void;
}

export type GameHydrationStatus =
    | { status: 'loading' | 'ready' }
    | { status: 'error'; error: unknown };
let gameHydrationStatus: GameHydrationStatus = { status: 'loading' };
const hydrationStatusListeners = new Set<() => void>();
export const getGameHydrationStatus = (): GameHydrationStatus => gameHydrationStatus;
export function subscribeGameHydrationStatus(listener: () => void): () => void {
    hydrationStatusListeners.add(listener);
    return () => { hydrationStatusListeners.delete(listener); };
}
function publishHydrationStatus(status: GameHydrationStatus) {
    gameHydrationStatus = status;
    hydrationStatusListeners.forEach(listener => listener());
}

export type RecoveryPersistenceStatus =
    | { status: 'idle' | 'pending' | 'saved' }
    | { status: 'failed'; error: unknown };

let recoveryPersistenceStatus: RecoveryPersistenceStatus = { status: 'idle' };
/** hasHydrated stays false until recovery is saved. Retry failures with persist.rehydrate(). */
export const getX01RecoveryPersistenceStatus = (): RecoveryPersistenceStatus => recoveryPersistenceStatus;

// Hydration, ordinary saves and confirmation share one queue so an older
// game snapshot cannot overtake an acknowledged transition.
let storageQueue: Promise<unknown> = Promise.resolve();
function serializeStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = storageQueue.then(operation);
    storageQueue = result.catch(() => undefined);
    return result;
}

// Keep the generated replacement after a failed write so retry uses the same IDs.
let recoveryRetry: { original: string; replacement: string } | undefined;
export class UnsupportedGameplayVersionError extends Error {
    constructor(readonly version: number) {
        super('Saved gameplay uses a newer storage version');
    }
}

const recoveryStorage = {
    getItem: (key: string): Promise<string | null> => serializeStorage(async () => {
        const original = await AsyncStorage.getItem(key);
        if (original === null) return null;
        const envelope = JSON.parse(original);
        // Versionless saves have historically hydrated without a Zustand migration.
        // Validate any explicit version before recovery can write a replacement.
        if (Object.prototype.hasOwnProperty.call(envelope, 'version')) {
            const version = envelope.version;
            if (!Number.isSafeInteger(version) || version < 0) {
                throw new Error('Invalid gameplay storage version');
            }
            if (version > gameStorageVersion) throw new UnsupportedGameplayVersionError(version);
        }
        let replacement: string;
        if (recoveryRetry?.original === original) {
            replacement = recoveryRetry.replacement;
        } else {
            const persisted = envelope.state as Partial<GameState>;
            const candidate = { ...persisted, matches: persisted.matches ?? [],
                currentLegWins: persisted.currentLegWins ?? {},
                currentMatch: persisted.currentMatch && envelope.version < 3
                    ? { ...persisted.currentMatch, status: 'IN_PROGRESS' as const } : persisted.currentMatch };
            const recovered = completeX01LegIfNeeded(candidate, operationMetadata());
            if (recovered.state === candidate) return original;
            replacement = JSON.stringify({ ...envelope, state: { ...persisted, ...recovered.state } });
            recoveryRetry = { original, replacement };
        }
        recoveryPersistenceStatus = { status: 'pending' };
        try {
            await AsyncStorage.setItem(key, replacement);
            recoveryPersistenceStatus = { status: 'saved' };
            recoveryRetry = undefined;
            return replacement;
        } catch (error) {
            recoveryPersistenceStatus = { status: 'failed', error };
            throw error; // Zustand handles the hydration rejection; hasHydrated remains false.
        }
    }),
    setItem: (key: string, value: string, verifyPractice = false) => serializeStorage(async () => {
        try {
            await AsyncStorage.setItem(key, value);
        } catch (error) {
            // A rejected promise can follow a successful write. Check inside the
            // same queue so no subsequent writer can race this acknowledgement.
            if (!verifyPractice || await AsyncStorage.getItem(key) !== value) throw error;
        }
    }),
    removeItem: (key: string) => serializeStorage(() => AsyncStorage.removeItem(key)),
};

function persistedGameState(state: GameState) {
    return {
        players: state.players,
        matches: state.matches,
        currentMatch: state.currentMatch,
        currentLegState: state.currentLegState,
        currentLegId: state.currentLegId,
        currentLegWins: state.currentLegWins,
        aroundTheClockStatesByPlayer: state.aroundTheClockStatesByPlayer,
        aroundTheClockSessions: state.aroundTheClockSessions,
        aroundTheClockPlayerIds: state.aroundTheClockPlayerIds,
        aroundTheClockCurrentPlayerIndex: state.aroundTheClockCurrentPlayerIndex,
        aroundTheClockDartInTurn: state.aroundTheClockDartInTurn,
        aroundTheClockStartedAt: state.aroundTheClockStartedAt,
        aroundTheClockWinnerPlayerId: state.aroundTheClockWinnerPlayerId,
        aroundTheClockUndoStack: state.aroundTheClockUndoStack,
        practice: state.practice,
    };
}

type PersistedGameState = Partial<ReturnType<typeof persistedGameState>>;
type GamePersistence = [['zustand/persist', PersistedGameState]];
const jsonStorage = createJSONStorage<PersistedGameState>(() => recoveryStorage)!;
const gameStorage: typeof jsonStorage = {
    ...jsonStorage,
    setItem: (key, value) => {
        const payload = value.state.practice;
        const trackWrite = payload !== undefined && readPractice(payload).writable && getPracticeSaveStatus(payload) !== 'saved';
        const write = recoveryStorage.setItem(key, JSON.stringify(value), trackWrite);
        if (trackWrite) trackPracticeWrite(payload, write);
        return write;
    },
};
const confirmation = createX01Confirmation({
    read: () => AsyncStorage.getItem(gameStorageKey),
    write: candidate => AsyncStorage.setItem(gameStorageKey, candidate),
    enqueue: serializeStorage,
});
export const getX01ConfirmationStatus = confirmation.status;
export const subscribeX01ConfirmationStatus = confirmation.subscribe;
export const isX01ConfirmationLocked = confirmation.locked;

const createGameState: StateCreator<GameState, [], GamePersistence> = (publish, get, api) => {
    const isCurrent = (context: X01InputContext) => !staleInput(get(), context);
    let publishingMutation = 0;
    const mutationBlocked = () => gameHydrationStatus.status !== 'ready' || confirmation.locked();
    function saveMutation<T>(save: () => T) {
        // Zustand notifies subscribers before its persistence adapter enqueues
        // the write. A subscriber cannot move a confirmation ahead of that write.
        publishingMutation++;
        try {
            return save();
        } finally {
            publishingMutation--;
        }
    }
    // Use the vanilla setter for an acknowledged transition. Calling the
    // persist-wrapped setter here would write the same snapshot again.
    const publishConfirmed = (result: X01OperationResult) => {
        const checkout = result.outcome === 'match-completed' || result.outcome === 'leg-completed'
            ? checkoutOf(result.state.matches.find(m => m.id === result.matchId)) : undefined;
        publish({ ...result.state, checkout });
        acknowledgePracticeWrite(get().practice);
    };

    const initialize: StateCreator<GameState> = save => {
        const set = (update: Partial<GameState> | ((state: GameState) => Partial<GameState>)) => {
            if (mutationBlocked()) return;
            saveMutation(() => save(state => {
                const change = typeof update === 'function' ? update(state) : update;
                return { ...change, checkout: change.checkout === state.checkout ? undefined : change.checkout };
            }));
            confirmation.discardIfStale(isCurrent);
        };
        const saveTransition = (result: X01OperationResult) => {
            const next = { ...get(), ...result.state };
            return confirmation.save({ result, candidate: JSON.stringify({
                state: persistedGameState(next), version: gameStorageVersion,
            }) }, publishConfirmed);
        };
        const writablePractice = () => {
            if (publishingMutation || confirmation.locked() || gameHydrationStatus.status !== 'ready') return;
            const view = readPractice(get().practice);
            if (view.writable) return view.data;
        };
        return {
            players: [],
            matches: [],

            currentMatch: undefined,
            currentLegState: undefined,
            currentLegId: undefined,
            currentLegWins: {},

            aroundTheClockStatesByPlayer: {},
            aroundTheClockSessions: [],
            aroundTheClockPlayerIds: [],
            aroundTheClockCurrentPlayerIndex: 0,
            aroundTheClockDartInTurn: 0,
            aroundTheClockStartedAt: undefined,
            aroundTheClockWinnerPlayerId: undefined,
            aroundTheClockUndoStack: [],
            practice: undefined,

            changePractice: command => {
                const data = writablePractice();
                if (!data) return false;
                if (command.type === 'start' && command.playerIds.some(id => !get().players.some(p => p.id === id && !p.isHidden))) return false;
                const practice = changePractice(data, command, { id: command.type === 'start' ? uuid() : command.sessionId, now: new Date().toISOString() });
                if (!practice) return false;
                set({ practice });
                return true;
            },
            recordPracticeAttempt: (context, input) => {
                const data = writablePractice();
                const result = data && recordPracticeAttempt(data, context, input, new Date().toISOString());
                if (result) set({ practice: result.next });
                return result;
            },
            retryPracticeSave: () => {
                if (!writablePractice()) return;
                const { practice } = get();
                if (getPracticeSaveStatus(practice) === 'failed') set({ practice });
            },

            addPlayer: (name, nickname, flag) => {
                if (mutationBlocked()) return;
                const newPlayer: Player = {
                    id: uuid(),
                    name,
                    nickname,
                    flag,
                    isHidden: false,
                    createdAt: new Date().toISOString(),
                };
                set(state => ({ players: [...state.players, newPlayer] }));
                return newPlayer;
            },

            updatePlayer: (playerId, updates) => {
                set(state => ({
                    players: state.players.map(p => (p.id === playerId ? { ...p, ...updates } : p)),
                }));
            },

            togglePlayerHidden: (playerId) => {
                set(state => ({
                    players: state.players.map(p => (p.id === playerId ? { ...p, isHidden: !p.isHidden } : p)),
                }));
            },

            startMatch: ({ playerIds, startScore, bestOfLegs, visitCompletionPolicy }) => {
                if (mutationBlocked()) return;
                const { matches, currentMatch } = get();
                const now = new Date().toISOString();
                const matchId = uuid();
                const legId = uuid();
                const { match: newMatch, leg, wins: initialLegWins } = createX01Match(
                    { playerIds, startScore, bestOfLegs, visitCompletionPolicy }, matchId, now,
                );

                // Starting another X01 match preserves the previous one as abandoned.
                let nextMatches = matches.map(match =>
                    currentMatch && match.id === currentMatch.id && match.status === 'IN_PROGRESS'
                        ? { ...currentMatch, status: 'ABANDONED' as const, abandonedAt: now }
                        : match
                );

                if (currentMatch && !nextMatches.some(match => match.id === currentMatch.id)) {
                    nextMatches = [
                        ...nextMatches,
                        { ...currentMatch, status: 'ABANDONED', abandonedAt: now },
                    ];
                }

                set({
                    matches: [...nextMatches, newMatch],
                    currentMatch: newMatch,
                    currentLegState: leg,
                    currentLegId: legId,
                    currentLegWins: initialLegWins,
                });
            },

            abandonMatch: () => {
                const { matches, currentMatch } = get();
                const abandonedAt = new Date().toISOString();

                let nextMatches = matches;
                if (currentMatch) {
                    const abandonedMatch: Match = {
                        ...currentMatch,
                        status: 'ABANDONED',
                        abandonedAt,
                    };

                    const exists = matches.some(match => match.id === currentMatch.id);
                    nextMatches = exists
                        ? matches.map(match => (match.id === currentMatch.id ? abandonedMatch : match))
                        : [...matches, abandonedMatch];
                }

                set({
                    matches: nextMatches,
                    currentMatch: undefined,
                    currentLegState: undefined,
                    currentLegId: undefined,
                    currentLegWins: {},
                });
            },

            deleteMatch: matchId => {
                const { currentMatch } = get();
                const deletingActiveMatch = currentMatch?.id === matchId;

                set(state => ({
                    matches: state.matches.filter(match => match.id !== matchId),
                    ...(deletingActiveMatch
                        ? {
                            currentMatch: undefined,
                            currentLegState: undefined,
                            currentLegId: undefined,
                            currentLegWins: {},
                        }
                        : {}),
                }));
            },

            addDart: (segment, multiplier, expectedLegId) => {
                if (mutationBlocked()) return { state: get(), outcome: 'unchanged', matchFinished: false };
                const input = { kind: 'dart', source: 'keypad', landing: segment === 0
                    ? { kind: 'miss' }
                    : segment === 25 ? { kind: 'bull', multiplier }
                        : { kind: 'number', segment: segment as BoardNumber, multiplier } } as DetailedDartInput;
                const result = recordX01Dart(get(), expectedLegId ?? get().currentLegId ?? '', input, operationMetadata());
                if (result.state !== get()) set(result.state);
                return result;
            },

            dismissCheckout: ticket => {
                if (get().checkout === ticket && !mutationBlocked()) publish({ checkout: undefined });
            },
            undoCheckout: async ticket => {
                const state = get();
                if (!ticket || ticket !== state.checkout || publishingMutation || confirmation.locked()
                    || gameHydrationStatus.status !== 'ready') return false;
                const match = state.matches.find(m => m.id === ticket.matchId);
                if (!match || (ticket.final ? !!state.currentMatch : state.currentMatch !== match
                    || state.currentLegState?.turnDarts.length || state.currentLegState?.visits.length)) return false;
                const restored = reverseCheckout(match, ticket);
                if (!restored) return false;
                const matches = state.matches.map(item => item === match ? restored.currentMatch : item);
                return !!await saveTransition({ state: { ...restored, matches }, outcome: 'unchanged',
                    matchId: match.id, matchFinished: false });
            },
            recordDetailedDart: (input, context) => {
                const state = get();
                if (mutationBlocked()) return { state, outcome: 'unchanged', matchFinished: false };
                const blocked = staleInput(state, context);
                if (blocked) return blocked;
                const result = recordX01Dart(state, context.legId, input, operationMetadata());
                if (result.matchFinished) return saveTransition(result);
                if (result.state !== state) set({ ...result.state, checkout: result.outcome === 'leg-completed'
                    ? checkoutOf(result.state.currentMatch) : undefined });
                return result;
            },

            undoDart: (context, wholeVisit = false) => {
                if (mutationBlocked()) return;
                const state = get();
                const { currentLegState } = state;
                if (context && staleInput(state, context)) return;
                if (!currentLegState) return;

                if (currentLegState.turnDarts.length > 0 && !wholeVisit) {
                    set({ currentLegState: undoLastDart(currentLegState) });
                    return;
                }

                let leg = currentLegState;
                if (leg.turnDarts.length === 0) {
                    const lastVisit = leg.visits?.[leg.visits.length - 1];
                    if (!lastVisit) return;
                    const remainingBefore = inferRemainingBefore(lastVisit);
                    const { segments, multipliers } = lastVisit;
                    const restoredTurnDarts = Array.isArray(segments) && Array.isArray(multipliers)
                        ? (lastVisit.scores ?? []).map((score, index) => ({
                            segment: segments[index] ?? 0,
                            multiplier: multipliers[index] ?? 1,
                            score: score ?? 0,
                        }))
                        : (lastVisit.scores ?? []).map(score => inferDartFromScore(score ?? 0));
                    leg = {
                        ...leg,
                        visits: leg.visits.slice(0, -1),
                        currentPlayerId: lastVisit.playerId,
                        winnerPlayerId: undefined,
                        turnStartRemaining: remainingBefore,
                        turnDarts: restoredTurnDarts,
                        turnStatus: lastVisit.isBust ? 'BUST' : 'IN_PROGRESS',
                        scoresByPlayer: {
                            ...leg.scoresByPlayer,
                            [lastVisit.playerId]: lastVisit.isBust ? remainingBefore : lastVisit.remainingAfter,
                        },
                    };
                }
                if (wholeVisit) {
                    for (const _dart of leg.turnDarts) leg = undoLastDart(leg);
                }
                if (leg !== currentLegState) set({ currentLegState: leg });
            },

            endTurn: (expectedLegId, context) => {
                const state = get();
                if (mutationBlocked() || resolveVisitCompletionPolicy(state.currentMatch?.visitCompletionPolicy) === 'manual') {
                    return { state, outcome: 'unchanged', matchFinished: false };
                }
                const blocked = context && staleInput(state, context);
                if (blocked) return blocked;
                const result = endX01Turn(state, expectedLegId, operationMetadata());
                if (result.state !== state) set(result.state);
                return result;
            },

            confirmX01Visit: context => {
                const state = get();
                if (publishingMutation || gameHydrationStatus.status !== 'ready'
                    || resolveVisitCompletionPolicy(state.currentMatch?.visitCompletionPolicy) !== 'manual') return Promise.resolve(undefined);
                return confirmation.confirm(context, state, isCurrent, () => {
                    const result = endX01Turn(state, context.legId, operationMetadata());
                    return result.state === state ? undefined : result;
                }, result => {
                    const { currentMatch, currentLegId, currentLegState, currentLegWins } = result.state;
                    // Keep the original transition/IDs but include any unrelated
                    // edits made after a known, unsuccessful save.
                    const updatedMatch = result.state.matches.find(match => match.id === context.matchId);
                    const matches = result.outcome === 'visit-completed' || !updatedMatch
                        ? state.matches
                        : [...state.matches.filter(match => match.id !== context.matchId), updatedMatch];
                    const next = { ...state, currentMatch, currentLegId, currentLegState, currentLegWins, matches };
                    return {
                        result: { ...result, state: next },
                        candidate: JSON.stringify({ state: persistedGameState(next), version: gameStorageVersion }),
                    };
                }, publishConfirmed);
            },

            checkX01Confirmation: () => confirmation.check(publishConfirmed),

            // Compatibility for callers recovering an old committed checkout.
            finishLegIfNeeded: () => {
                if (mutationBlocked()) return { matchFinished: false };
                const result = completeX01LegIfNeeded(get(), operationMetadata());
                if (result.state !== get()) set(result.state);
                return { matchFinished: result.matchFinished, matchId: result.matchId };
            },

            startAroundTheClock: (playerIds, maxTarget = 20) => {
                const states: Record<string, AroundTheClockState> = {};
                for (const pid of playerIds) states[pid] = createInitialAroundTheClockState(maxTarget);

                set({
                    aroundTheClockStatesByPlayer: states,
                    aroundTheClockPlayerIds: playerIds,
                    aroundTheClockCurrentPlayerIndex: 0,
                    aroundTheClockDartInTurn: 0,
                    aroundTheClockStartedAt: new Date().toISOString(),
                    aroundTheClockWinnerPlayerId: undefined,
                    aroundTheClockUndoStack: [],
                });
            },

            registerAroundTheClockDart: hit => {
                const {
                    aroundTheClockStatesByPlayer,
                    aroundTheClockPlayerIds,
                    aroundTheClockCurrentPlayerIndex,
                    aroundTheClockDartInTurn,
                    aroundTheClockWinnerPlayerId,
                    aroundTheClockSessions,
                    aroundTheClockUndoStack,
                } = get();

                if (aroundTheClockWinnerPlayerId) return;
                if (aroundTheClockPlayerIds.length === 0) return;

                const currentPlayerId = aroundTheClockPlayerIds[aroundTheClockCurrentPlayerIndex];
                const currentState = aroundTheClockStatesByPlayer[currentPlayerId];
                if (!currentState) return;

                const snapshot: AroundTheClockUndoSnapshot = {
                    statesByPlayer: cloneAroundTheClockStates(aroundTheClockStatesByPlayer),
                    currentPlayerIndex: aroundTheClockCurrentPlayerIndex,
                    dartInTurn: aroundTheClockDartInTurn,
                    winnerPlayerId: aroundTheClockWinnerPlayerId,
                    sessionsLength: aroundTheClockSessions.length,
                };
                const nextUndoStack = [...aroundTheClockUndoStack, snapshot].slice(-500);

                const updatedPlayerState = applyAroundTheClockDart(currentState, hit);
                const nextStates = {
                    ...aroundTheClockStatesByPlayer,
                    [currentPlayerId]: updatedPlayerState,
                };

                if (updatedPlayerState.isFinished) {
                    const finishedAt = new Date().toISOString();
                    const createdAt = get().aroundTheClockStartedAt ?? finishedAt;
                    const session: AroundTheClockSession = {
                        id: uuid(),
                        playerIds: [...aroundTheClockPlayerIds],
                        winnerPlayerId: currentPlayerId,
                        createdAt,
                        finishedAt,
                        maxTarget: updatedPlayerState.maxTarget,
                        results: buildClassicResults(aroundTheClockPlayerIds, nextStates),
                    };

                    set({
                        aroundTheClockStatesByPlayer: nextStates,
                        aroundTheClockWinnerPlayerId: currentPlayerId,
                        aroundTheClockSessions: [...aroundTheClockSessions, session],
                        aroundTheClockUndoStack: nextUndoStack,
                    });
                    return;
                }

                const next = advanceClassicTurn(aroundTheClockCurrentPlayerIndex, aroundTheClockDartInTurn, aroundTheClockPlayerIds.length);
                set({
                    aroundTheClockStatesByPlayer: nextStates,
                    aroundTheClockCurrentPlayerIndex: next.playerIndex,
                    aroundTheClockDartInTurn: next.dartSlot,
                    aroundTheClockUndoStack: nextUndoStack,
                });
            },

            undoAroundTheClockDart: () => {
                const {
                    aroundTheClockUndoStack,
                    aroundTheClockSessions,
                } = get();
                const snapshot = aroundTheClockUndoStack[aroundTheClockUndoStack.length - 1];
                if (!snapshot) return;

                set({
                    aroundTheClockStatesByPlayer: cloneAroundTheClockStates(snapshot.statesByPlayer),
                    aroundTheClockCurrentPlayerIndex: snapshot.currentPlayerIndex,
                    aroundTheClockDartInTurn: snapshot.dartInTurn,
                    aroundTheClockWinnerPlayerId: snapshot.winnerPlayerId,
                    aroundTheClockSessions: aroundTheClockSessions.slice(0, snapshot.sessionsLength),
                    aroundTheClockUndoStack: aroundTheClockUndoStack.slice(0, -1),
                });
            },

            resetAroundTheClock: () => {
                set({
                    aroundTheClockStatesByPlayer: {},
                    aroundTheClockPlayerIds: [],
                    aroundTheClockCurrentPlayerIndex: 0,
                    aroundTheClockDartInTurn: 0,
                    aroundTheClockStartedAt: undefined,
                    aroundTheClockWinnerPlayerId: undefined,
                    aroundTheClockUndoStack: [],
                });
            },
        };
    };
    const initial = persist<GameState, [], [], PersistedGameState>(
        initialize,
        {
            name: gameStorageKey,
            version: gameStorageVersion,
            storage: gameStorage,
            merge: (saved, current) => {
                const fields = saved as PersistedGameState | undefined;
                return { ...current, ...fields, checkout: undefined, practice: fields?.practice };
            },
            onRehydrateStorage: () => {
                publishHydrationStatus({ status: 'loading' });
                return (_state, error) => {
                    // Zustand catches hydration failures instead of rejecting rehydrate().
                    // Superseded attempts never reach this callback in 5.0.11.
                    if (_state === undefined || error !== undefined) {
                        publishHydrationStatus({ status: 'error', error: error ?? new Error('Game hydration failed') });
                    }
                };
            },
            migrate: (persistedState, version) => {
                let state = persistedState as Partial<GameState>;

                if (version < 2) {
                    state = {
                        ...state,
                        currentMatch: state.currentMatch ?? undefined,
                        currentLegState: state.currentLegState ?? undefined,
                        currentLegId: state.currentLegId ?? undefined,
                        currentLegWins: state.currentLegWins ?? {},
                        aroundTheClockStatesByPlayer: state.aroundTheClockStatesByPlayer ?? {},
                        aroundTheClockPlayerIds: state.aroundTheClockPlayerIds ?? [],
                        aroundTheClockCurrentPlayerIndex: state.aroundTheClockCurrentPlayerIndex ?? 0,
                        aroundTheClockDartInTurn: state.aroundTheClockDartInTurn ?? 0,
                        aroundTheClockStartedAt: state.aroundTheClockStartedAt ?? undefined,
                        aroundTheClockWinnerPlayerId: state.aroundTheClockWinnerPlayerId ?? undefined,
                    };
                }

                if (version < 3) {
                    const canResumeCurrentMatch = Boolean(
                        state.currentMatch && state.currentLegState && state.currentLegId
                    );
                    const activeMatchId = canResumeCurrentMatch ? state.currentMatch?.id : undefined;

                    let migratedMatches = (state.matches ?? []).map(match => ({
                        ...match,
                        status: match.finishedAt
                            ? 'COMPLETED' as const
                            : match.id === activeMatchId
                                ? 'IN_PROGRESS' as const
                                : 'ABANDONED' as const,
                    }));

                    let migratedCurrentMatch = canResumeCurrentMatch && state.currentMatch
                        ? { ...state.currentMatch, status: 'IN_PROGRESS' as const }
                        : undefined;

                    if (
                        migratedCurrentMatch &&
                        !migratedMatches.some(match => match.id === migratedCurrentMatch?.id)
                    ) {
                        migratedMatches = [...migratedMatches, migratedCurrentMatch];
                    }

                    state = {
                        ...state,
                        matches: migratedMatches,
                        currentMatch: migratedCurrentMatch,
                        currentLegState: canResumeCurrentMatch ? state.currentLegState : undefined,
                        currentLegId: canResumeCurrentMatch ? state.currentLegId : undefined,
                        currentLegWins: canResumeCurrentMatch ? (state.currentLegWins ?? {}) : {},
                    };
                }


                if (version < 4) {
                    const migratedSessions = (state.aroundTheClockSessions ?? []).map(session => {
                        const legacySession = session as AroundTheClockSession & {
                            playerId?: string;
                            dartsThrown?: number;
                            bestStreak?: number;
                        };

                        if (
                            Array.isArray(legacySession.playerIds) &&
                            Array.isArray(legacySession.results)
                        ) {
                            return legacySession;
                        }

                        const legacyPlayerId = legacySession.playerId;
                        const maxTarget = legacySession.maxTarget ?? 20;

                        return {
                            id: legacySession.id,
                            playerIds: legacyPlayerId ? [legacyPlayerId] : [],
                            winnerPlayerId: legacyPlayerId,
                            createdAt: legacySession.createdAt,
                            finishedAt: legacySession.finishedAt,
                            maxTarget,
                            results: legacyPlayerId
                                ? [{
                                    playerId: legacyPlayerId,
                                    completed: true,
                                    targetReached: maxTarget,
                                    dartsThrown: legacySession.dartsThrown ?? 0,
                                    bestStreak: legacySession.bestStreak ?? 0,
                                    hitsByNumber: {},
                                }]
                                : [],
                        } satisfies AroundTheClockSession;
                    });

                    state = {
                        ...state,
                        aroundTheClockSessions: migratedSessions,
                        aroundTheClockUndoStack: [],
                    };
                }

                state = {
                    ...state,
                    aroundTheClockUndoStack: state.aroundTheClockUndoStack ?? [],
                };

                return state;
            },
            partialize: persistedGameState,
        }
    )(publish, get, api);

    const store = api as Mutate<StoreApi<GameState>, GamePersistence>;
    const setState = store.setState;
    store.setState = ((...args: Parameters<typeof setState>) => {
        if (mutationBlocked()) return;
        const pending = saveMutation(() => setState(...args));
        confirmation.discardIfStale(isCurrent);
        return pending;
    }) as typeof setState;
    const { clearStorage, rehydrate } = store.persist;
    store.persist.clearStorage = () => { if (!mutationBlocked()) clearStorage(); };
    store.persist.rehydrate = () => confirmation.locked() ? Promise.resolve() : rehydrate();
    return initial;
};

export const useGameStore = create<GameState>()(createGameState);

// Verify the screen projection against the committed envelope behind earlier writes.
export async function committedGameplay() {
    const state = useGameStore.getState();
    const available = () => gameHydrationStatus.status === 'ready' && !confirmation.locked()
        && state === useGameStore.getState();
    if (!available()) return;
    return serializeStorage(async () => {
        const raw = await AsyncStorage.getItem(gameStorageKey);
        if (!available()) return;
        const initial = useGameStore.getInitialState();
        let saved = initial;
        if (raw !== null) {
            let envelope;
            try { envelope = JSON.parse(raw); } catch { return; }
            if (!envelope || typeof envelope !== 'object' || envelope.version !== gameStorageVersion
                || !envelope.state || typeof envelope.state !== 'object' || Array.isArray(envelope.state)) return;
            const payload = envelope.state;
            const initialFields = persistedGameState(initial);
            const required = Object.keys(initialFields).filter(key =>
                initialFields[key as keyof PersistedGameState] !== undefined);
            if (!required.every(key => Object.prototype.hasOwnProperty.call(payload, key))) return;
            if (!['players', 'matches', 'aroundTheClockSessions', 'aroundTheClockPlayerIds', 'aroundTheClockUndoStack']
                .every(key => Array.isArray(payload[key]))) return;
            const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
            if (!record(payload.currentLegWins) || !record(payload.aroundTheClockStatesByPlayer)
                || !Number.isSafeInteger(payload.aroundTheClockCurrentPlayerIndex)
                || !Number.isSafeInteger(payload.aroundTheClockDartInTurn)) return;
            if (!payload.players.every(record) || !payload.matches.every(record)
                || !payload.aroundTheClockSessions.every(record)) return;
            saved = { ...initial, ...payload };
        }
        if (JSON.stringify(persistedGameState(saved)) === JSON.stringify(persistedGameState(state))) return state;
    });
}

// This event runs after hasHydrated becomes true, including automatic startup.
// recoveryStorage is async, so registration precedes startup completion.
useGameStore.persist.onFinishHydration(state => {
    if (readPractice(state.practice).writable) acknowledgePracticeWrite(state.practice);
    publishHydrationStatus({ status: 'ready' });
});

/** Coalesce repeated UI retries; loading is published synchronously by rehydrate(). */
export async function retryGameHydration(): Promise<void> {
    if (gameHydrationStatus.status !== 'error') return;
    await useGameStore.persist.rehydrate();
}

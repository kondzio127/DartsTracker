import type { ClockProgress, ClockTarget, ClockTurn, PracticeAttempt, PracticeObservation, PracticeSession } from '../types/practice';
import type { DartLanding } from '../types/scoring';
import { clockTarget } from '../types/practice';
import { validateDetailedDartInput, validateIntendedTarget } from './scoringValidation';

export const CLOCK_TARGETS = 20;
export const CLOCK_DARTS_PER_TURN = 3;

export function clockStandings(playerIds: readonly string[], progress: ClockProgress) {
    const best = Math.max(...playerIds.map(id => progress.completedTargets[id]));
    const tied = playerIds.filter(id => progress.completedTargets[id] === best).length > 1;
    return playerIds.map((id, index) => ({
        id, completed: progress.completedTargets[id], active: index === progress.playerIndex,
        lead: progress.completedTargets[id] === best ? (tied ? 'Tied lead' : 'Leader') : undefined,
    }));
}

export function clockOutcome(target: ClockTarget, landing: DartLanding) {
    if (landing.kind === 'miss') return 'miss';
    return landing.kind === 'number' && landing.segment === target.segment ? 'hit' : 'off-target';
}

export function practiceOutcome(target: ClockTarget, input: PracticeObservation) {
    return input.kind === 'reported-outcome' ? input.outcome : clockOutcome(target, input.landing);
}

/** The target belongs to the replay or captured turn. A caller cannot set it. */
export function validatePracticeObservation(value: unknown): PracticeObservation | undefined {
    if (!isRecord(value)) return;
    if (value.kind === 'reported-outcome') {
        if ((value.outcome === 'hit' || value.outcome === 'target-missed')
            && Object.keys(value).every(key => key === 'kind' || key === 'outcome' || key === 'intendedTarget')) {
            return { kind: 'reported-outcome', outcome: value.outcome };
        }
        return;
    }
    if (Object.keys(value).some(key => key !== 'kind' && key !== 'source' && key !== 'landing' && key !== 'intendedTarget')) return;
    const input = validateDetailedDartInput({ kind: value.kind, source: value.source, landing: value.landing });
    if (input.valid) return { kind: input.value.kind, source: input.value.source, landing: input.value.landing };
}

export function clockTurn(session: Pick<PracticeSession, 'playerIds'>, progress: ClockProgress): ClockTurn | undefined {
    if (progress.winnerPlayerId) return undefined;
    const playerId = session.playerIds[progress.playerIndex];
    return { playerId, dartSlot: progress.dartSlot, target: clockTarget(progress.completedTargets[playerId] + 1) };
}

export function applyClockAttempt(session: Pick<PracticeSession, 'playerIds'>, progress: ClockProgress, turn: ClockTurn, input: PracticeObservation): ClockProgress {
    const hit = practiceOutcome(turn.target, input) === 'hit';
    const completedTargets = hit
        ? { ...progress.completedTargets, [turn.playerId]: turn.target.segment }
        : progress.completedTargets;
    if (hit && turn.target.segment === CLOCK_TARGETS) {
        return { ...progress, completedTargets, winnerPlayerId: turn.playerId };
    }
    const dartSlot = (progress.dartSlot + 1) % CLOCK_DARTS_PER_TURN;
    const playerIndex = dartSlot === 0 ? (progress.playerIndex + 1) % session.playerIds.length : progress.playerIndex;
    return { completedTargets, playerIndex, dartSlot };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function practiceOrdinals(session: PracticeSession) {
    const ordinals = new Map<number, number>();
    for (const row of session.attempts as readonly unknown[]) {
        if (isRecord(row) && typeof row.ordinal === 'number') ordinals.set(row.ordinal, (ordinals.get(row.ordinal) ?? 0) + 1);
    }
    return ordinals;
}

type ClockReplay = { progress: ClockProgress; classified: readonly PracticeAttempt[]; complete: boolean; ordinals: ReadonlyMap<number, number> };
const replayCache = new WeakMap<PracticeSession, ClockReplay>();

/** An invalid row breaks the chronology. Later rows cannot re-establish the authoritative target. */
export function replayClock(session: PracticeSession): ClockReplay {
    const cached = replayCache.get(session);
    if (cached) return cached;
    let progress: ClockProgress = {
        completedTargets: Object.fromEntries(session.playerIds.map(id => [id, 0])), playerIndex: 0, dartSlot: 0,
    };
    let previousOrdinal = 0;
    const classified: PracticeAttempt[] = [];
    const ordinals = practiceOrdinals(session);
    for (const row of session.attempts as readonly unknown[]) {
        const turn = clockTurn(session, progress);
        if (!turn || !isRecord(row) || row.playerId !== turn.playerId
            || typeof row.ordinal !== 'number' || !Number.isSafeInteger(row.ordinal)
            || row.ordinal <= previousOrdinal || row.ordinal >= session.nextOrdinal || ordinals.get(row.ordinal) !== 1) break;
        const input = validatePracticeObservation(row.input);
        const target = validateIntendedTarget(isRecord(row.input) ? row.input.intendedTarget : undefined);
        if (!input || !target.valid || target.value.kind !== 'any-ring' || target.value.segment !== turn.target.segment) break;
        previousOrdinal = row.ordinal;
        classified.push({ ordinal: row.ordinal, playerId: turn.playerId, input: { ...input, intendedTarget: turn.target } });
        progress = applyClockAttempt(session, progress, turn, input);
    }
    const expectedWinner = session.status === 'completed' ? session.winnerPlayerId : undefined;
    const replay = { progress, classified, ordinals,
        complete: classified.length === session.attempts.length && progress.winnerPlayerId === expectedWinner };
    replayCache.set(session, replay);
    return replay;
}

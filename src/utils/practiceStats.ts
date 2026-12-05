import { CLOCK_TARGETS, isRecord, practiceOutcome, replayClock } from '../engine/practiceAroundTheClock';
import { DARTBOARD_SEGMENT_ORDER } from '../engine/dartboardGeometry';
import type { PracticeSession } from '../types/practice';

const count = () => ({ attempts: 0, hits: 0, offTarget: 0, misses: 0 });
const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;

export function getPracticePlayerStats(session: PracticeSession, playerId: string) {
    const { classified, complete, ordinals } = replayClock(session);
    const totals = count();
    const byTarget = Array.from({ length: CLOCK_TARGETS }, count);
    const detailed = { attempts: 0, hits: 0, neighboring: 0, numbered: 0, single: 0, double: 0, treble: 0, outerBull: 0, innerBull: 0 };
    const landingCounts = new Map<string, number>();
    const quick = { attempts: 0, hits: 0, missedTarget: 0 };
    const recorded = (session.attempts as readonly unknown[]).filter(row => isRecord(row) && row.playerId === playerId
        && typeof row.ordinal === 'number' && Number.isSafeInteger(row.ordinal) && row.ordinal > 0
        && row.ordinal < session.nextOrdinal && ordinals.get(row.ordinal) === 1).length;
    for (const { playerId: id, input } of classified) {
        if (id !== playerId) continue;
        const outcome = practiceOutcome(input.intendedTarget, input);
        const hit = outcome === 'hit';
        for (const counters of [totals, byTarget[input.intendedTarget.segment - 1]]) {
            counters.attempts++;
            if (hit) counters.hits++;
            else if (outcome === 'miss') counters.misses++;
            else if (outcome === 'off-target') counters.offTarget++;
        }
        if (input.kind === 'reported-outcome') {
            quick.attempts++;
            if (hit) quick.hits++;
            else quick.missedTarget++;
            continue;
        }
        detailed.attempts++;
        if (hit) detailed.hits++;
        const landing = input.landing;
        let label: string;
        if (landing.kind === 'number') {
            detailed.numbered++;
            if (landing.multiplier === 1) detailed.single++;
            else if (landing.multiplier === 2) detailed.double++;
            else detailed.treble++;
            if (!hit) {
                const targetIndex = DARTBOARD_SEGMENT_ORDER.indexOf(input.intendedTarget.segment);
                const distance = Math.abs(targetIndex - DARTBOARD_SEGMENT_ORDER.indexOf(landing.segment));
                if (distance === 1 || distance === DARTBOARD_SEGMENT_ORDER.length - 1) detailed.neighboring++;
            }
            label = `${'SDT'[landing.multiplier - 1]}${landing.segment}`;
        } else if (landing.kind === 'bull') {
            if (landing.multiplier === 1) detailed.outerBull++;
            else detailed.innerBull++;
            label = landing.multiplier === 1 ? '25' : 'Bull';
        } else {
            label = 'Miss';
        }
        landingCounts.set(label, (landingCounts.get(label) ?? 0) + 1);
    }
    const completedTargets = byTarget.filter(target => target.hits > 0 && target.attempts > 0);
    return {
        recorded, ...totals,
        quick,
        detailed: { ...detailed, accuracy: ratio(detailed.hits, detailed.attempts),
            coverage: ratio(detailed.attempts, recorded), landings: [...landingCounts] },
        coverage: complete ? 'complete' as const : totals.attempts ? 'partial' as const : 'unavailable' as const,
        accuracy: ratio(totals.hits, totals.attempts),
        byTarget: byTarget.map((target, index) => ({ ...target, target: index + 1, accuracy: ratio(target.hits, target.attempts) })),
        targetsCompleted: completedTargets.length,
        playerCompleted: completedTargets.length === CLOCK_TARGETS,
        dartsPerCompletedTarget: ratio(completedTargets.reduce((sum, target) => sum + target.attempts, 0), completedTargets.length),
    };
}

export function getPracticeCompletionStats(sessions: readonly PracticeSession[]) {
    let finished = 0;
    let abandoned = 0;
    let excluded = 0;
    for (const session of sessions) {
        if (session.status !== 'completed' && session.status !== 'abandoned') continue;
        if (!replayClock(session).complete) excluded++;
        else if (session.status === 'completed') finished++;
        else abandoned++;
    }
    return { finished, abandoned, excluded, rate: ratio(finished, finished + abandoned) };
}

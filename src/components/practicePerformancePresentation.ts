import type { getPracticePlayerStats } from '../utils/practiceStats';

export type PracticePlayerStats = ReturnType<typeof getPracticePlayerStats>;
type TargetStats = PracticePlayerStats['byTarget'][number];

export const formatAccuracy = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;

export function describePracticeTarget(target: TargetStats, coverage: PracticePlayerStats['coverage']) {
    const accuracy = formatAccuracy(target.accuracy);
    const description = target.attempts > 0
        ? `${target.hits} ${target.hits === 1 ? 'hit' : 'hits'} from ${target.attempts} ${target.attempts === 1 ? 'attempt' : 'attempts'}`
        : coverage === 'complete' ? 'Unattempted' : 'No verified attempts';
    return {
        accuracy,
        compactAccuracy: accuracy.replace('.0%', '%'),
        description,
        accessibleLabel: `Target ${target.target}, ${description}${target.accuracy === null ? ', accuracy unavailable' : `, ${accuracy}`}`,
    };
}

export function practiceLandingGroups(stats: PracticePlayerStats) {
    return [
        { label: 'Singles', count: stats.detailed.single },
        { label: 'Doubles', count: stats.detailed.double },
        { label: 'Trebles', count: stats.detailed.treble },
        { label: 'Outer bulls (25)', count: stats.detailed.outerBull },
        { label: 'Inner bulls (50)', count: stats.detailed.innerBull },
        { label: 'Explicit board misses', count: stats.misses },
    ];
}

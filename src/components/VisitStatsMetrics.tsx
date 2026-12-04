import React from 'react';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';
import type { StatsCoverage, VisitStats } from '../utils/stats';

export const checkoutConversionHelp = 'Checkouts divided by visits that started with a finish available in up to three darts.';

export function formatStat(value: number | null, suffix = ''): string {
    return value === null ? '—' : `${value.toFixed(1)}${suffix}`;
}

export function formatConversion({ successes, opportunities, pct }: VisitStats['checkouts']['overall']): string {
    return pct === null ? '—' : `${successes}/${opportunities} (${formatStat(pct, '%')})`;
}

export function formatRecordedDarts({ count, coverage }: VisitStats['recordedDarts']): string {
    return `${count ?? '—'}${coverage.quality === 'partial' ? ' (partial count)' : ''}`;
}

export function coverageNote(coverage: StatsCoverage, unit: 'visit' | 'leg'): string | null {
    if (!coverage.excluded) return null;
    const total = coverage.usable + coverage.excluded;
    return `${coverage.usable}/${total} ${unit}${total === 1 ? '' : 's'} usable`;
}

export function StatsNote({ children }: { children: React.ReactNode }) {
    const theme = useAppTheme();
    if (!children) return null;
    return <Text style={{ color: theme.muted, fontSize: 12 }}>{children}</Text>;
}

export default function VisitStatsMetrics({ stats, includeConversion = true }: { stats: VisitStats; includeConversion?: boolean }) {
    const { average, recordedDarts, checkouts, outcomes } = stats;
    const averageNote = coverageNote(average.coverage, 'visit');
    const conversionNote = coverageNote(checkouts.coverage, 'visit');
    const outcomeNote = coverageNote(outcomes.coverage, 'visit');
    return (
        <>
            <Text>3-dart avg: {formatStat(average.value)}{average.value !== null && averageNote ? ' (partial)' : ''}</Text>
            <StatsNote>{averageNote && `Average: ${averageNote}.`}</StatsNote>
            <Text>Recorded darts: {formatRecordedDarts(recordedDarts)}</Text>
            <StatsNote>{recordedDarts.coverage.excluded !== average.coverage.excluded
                && coverageNote(recordedDarts.coverage, 'visit')}</StatsNote>
            {includeConversion && (
                <>
                    <Text>Checkout visits converted: {formatConversion(checkouts.overall)}</Text>
                    <StatsNote>{conversionNote && `Conversion: ${conversionNote}.`}</StatsNote>
                </>
            )}
            <Text>Recorded checkouts: {outcomes.coverage.usable ? outcomes.checkouts : '—'}
                {outcomes.coverage.quality === 'partial' ? ' (partial count)' : ''}</Text>
            <StatsNote>{outcomeNote && `Outcomes: ${outcomeNote}.`}</StatsNote>
        </>
    );
}

import { useMemo as useThemeMemo } from 'react';
import { useAppTheme } from '../theme/useAppTheme';
import { ThemeTokens } from '../theme/themes';
import Text from '../theme/ThemedText';
import ThemedCard from '../theme/ThemedCard';
// src/screens/PlayerStatsScreen.tsx

import React, { useState } from 'react';
import { ScrollView, View, Pressable, StyleSheet } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore } from '../store/gameStore';
import {
    getPlayerStatsByWindow,
    PlayerAggregatedStats,
    StatsWindowKey,
    DoubleLandings,
} from '../utils/stats';
import { checkoutConversionHelp, coverageNote, formatConversion, formatRecordedDarts, formatStat, StatsNote } from '../components/VisitStatsMetrics';
import { getFlagEmoji, getCountryName } from '../utils/flags';

type Props = NativeStackScreenProps<RootStackParamList, 'PlayerStats'>;


const WINDOW_LABELS: Record<StatsWindowKey, string> = {
    lastSession: 'Session',
    last7d: '7d',
    last30d: '30d',
    allTime: 'All',
};

function formatLegWinRate(pct: number | null, wins: number, legs: number): string {
    return pct === null ? '—' : `${formatStat(pct, '%')} (${wins}/${legs})`;
}

function fmtDelta(a: number, b: number, suffix = ''): string {
    const diff = a - b;
    const sign = diff > 0 ? '+' : '';
    return `${sign}${diff.toFixed(1)}${suffix}`;
}

function comparisonValue(value: number | null, quality: 'complete' | 'partial' | 'unavailable', suffix = ''): string {
    return formatStat(value, suffix) + (value !== null && quality === 'partial' ? '*' : '');
}

function coveredDelta(left: number | null, right: number | null, complete: boolean, suffix = ''): string {
    return complete && left !== null && right !== null ? fmtDelta(left, right, suffix) : '—';
}

function recordedCount(count: number, coverage: { usable: number }): string {
    return coverage.usable ? String(count) : '—';
}

function Pill(props: {
    label: string;
    selected: boolean;
    onPress: () => void;
}) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const { label, selected, onPress } = props;

    return (
        <Pressable
            onPress={onPress}
            style={({ pressed }) => [
                styles.pill,
                selected && styles.pillSelected,
                pressed && { opacity: 0.9 },
            ]}
        >
            <Text style={[styles.pillText, selected && styles.pillTextSelected]}>{label}</Text>
        </Pressable>
    );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    return <Text style={styles.sectionTitle}>{children}</Text>;
}

function MetricRow(props: {
    label: string;
    value: string;
}) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const { label, value } = props;

    return (
        <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>{label}</Text>
            <Text style={styles.metricValue}>{value}</Text>
        </View>
    );
}

function HighlightChip(props: { label: string; value: string | number }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const { label, value } = props;

    return (
        <View style={styles.highlightChip}>
            <Text style={styles.highlightChipValue}>{value}</Text>
            <Text style={styles.highlightChipLabel}>{label}</Text>
        </View>
    );
}

function SummaryCard({ stats }: { stats: PlayerAggregatedStats }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Summary</SectionTitle>

            <View style={styles.summaryGrid}>
                <View style={styles.bigStatCard}>
                    <Text style={styles.bigStatValue}>{formatStat(stats.average.value)}</Text>
                    <Text style={styles.bigStatLabel}>3-dart avg</Text>
                    <StatsNote>{coverageNote(stats.average.coverage, 'visit')}</StatsNote>
                </View>

                <View style={styles.bigStatCard}>
                    <Text style={styles.bigStatValue}>{formatStat(stats.first9.value)}</Text>
                    <Text style={styles.bigStatLabel}>First 9 avg</Text>
                    <StatsNote>{coverageNote(stats.first9.coverage, 'leg')}</StatsNote>
                </View>
            </View>

            <MetricRow label="Recorded darts" value={formatRecordedDarts(stats.recordedDarts)} />
            <View style={styles.highlightRow}>
                <HighlightChip label="Matches" value={stats.matchesPlayed} />
                <HighlightChip label="Legs won" value={stats.legsWon} />
                <HighlightChip label="180s" value={recordedCount(stats.scoringVisits.count180s, stats.scoringVisits.coverage)} />
                <HighlightChip label="140+" value={recordedCount(stats.scoringVisits.count140Plus, stats.scoringVisits.coverage)} />
            </View>
        </ThemedCard>
    );
}

function WinRateCard({ stats }: { stats: PlayerAggregatedStats }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Leg win %</SectionTitle>

            <MetricRow
                label="Started"
                value={formatLegWinRate(stats.legWinByStarting.startedPct, stats.legWinByStarting.legsStartedWon, stats.legWinByStarting.legsStarted)}
            />
            <MetricRow
                label="Didn’t start"
                value={formatLegWinRate(stats.legWinByStarting.notStartedPct, stats.legWinByStarting.legsNotStartedWon, stats.legWinByStarting.legsNotStarted)}
            />
        </ThemedCard>
    );
}

function CheckoutCard({ stats }: { stats: PlayerAggregatedStats }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Checkout visits converted</SectionTitle>
            <StatsNote>{checkoutConversionHelp}</StatsNote>

            <MetricRow
                label="Overall"
                value={formatConversion(stats.checkouts.overall)}
            />
            <MetricRow
                label="40–80"
                value={formatConversion(stats.checkouts.from40to80)}
            />
            <MetricRow
                label="81–120"
                value={formatConversion(stats.checkouts.from81to120)}
            />
            <MetricRow
                label="121–170"
                value={formatConversion(stats.checkouts.from121to170)}
            />
            <StatsNote>{coverageNote(stats.checkouts.coverage, 'visit')}</StatsNote>
            <MetricRow label="Recorded checkouts" value={stats.outcomes.coverage.usable ? String(stats.outcomes.checkouts) : '—'} />
            <StatsNote>{coverageNote(stats.outcomes.coverage, 'visit')}</StatsNote>
        </ThemedCard>
    );
}

function DoublesCard({ landings }: { landings: DoubleLandings }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Recorded double landings</SectionTitle>

            {landings.coverage.quality === 'unavailable' ? (
                <Text style={styles.emptyText}>Landing data unavailable</Text>
            ) : (
                <View style={{ gap: 10 }}>
                    {landings.bySegment.map(({ segment, count }) => (
                        <MetricRow
                            key={segment}
                            label={`D${segment}`}
                            value={String(count)}
                        />
                    ))}
                    {landings.bySegment.length === 0 && <StatsNote>0 observed numbered doubles</StatsNote>}
                    <MetricRow label="Inner bull" value={String(landings.innerBull)} />
                    {landings.coverage.quality === 'partial' && (
                        <StatsNote>{`Incomplete landing data in ${landings.coverage.excluded + landings.incompleteVisits} of ${landings.coverage.usable + landings.coverage.excluded} visits.`}</StatsNote>
                    )}
                </View>
            )}
        </ThemedCard>
    );
}

function HighlightsCard({ stats }: { stats: PlayerAggregatedStats }) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const bestLeg = stats.bestLeg;

    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Highlights</SectionTitle>

            <MetricRow
                label="Fastest recorded win"
                value={
                    bestLeg
                        ? `${bestLeg.startScore} start · ${bestLeg.dartsThrown} darts · ${formatStat(bestLeg.avg3Dart)} avg`
                        : '—'
                }
            />
            <StatsNote>Fewest darts in a win in this period, across all starting scores.</StatsNote>
            <StatsNote>{coverageNote(stats.bestLegCoverage, 'leg')}</StatsNote>
            <MetricRow label="100+" value={recordedCount(stats.scoringVisits.count100Plus, stats.scoringVisits.coverage)} />
            <MetricRow label="140+" value={recordedCount(stats.scoringVisits.count140Plus, stats.scoringVisits.coverage)} />
            <MetricRow label="180s" value={recordedCount(stats.scoringVisits.count180s, stats.scoringVisits.coverage)} />
            <StatsNote>{coverageNote(stats.scoringVisits.coverage, 'visit')}</StatsNote>
        </ThemedCard>
    );
}

function CompareCard(props: {
    leftLabel: string;
    rightLabel: string;
    left: PlayerAggregatedStats;
    right: PlayerAggregatedStats;
}) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const { leftLabel, rightLabel, left, right } = props;
    const coveredMetrics = [
        { label: '3-dart avg', a: left.average.value, b: right.average.value, left: left.average.coverage, right: right.average.coverage, suffix: '' },
        { label: 'First 9 avg', a: left.first9.value, b: right.first9.value, left: left.first9.coverage, right: right.first9.coverage, suffix: '' },
        { label: 'Checkout visits converted', a: left.checkouts.overall.pct, b: right.checkouts.overall.pct,
            left: left.checkouts.coverage, right: right.checkouts.coverage, suffix: '%' },
    ];
    const leftScores = left.scoringVisits;
    const rightScores = right.scoringVisits;
    const scoresComplete = leftScores.coverage.quality === 'complete' && rightScores.coverage.quality === 'complete';
    const partial = coveredMetrics.some(metric => metric.left.quality === 'partial' || metric.right.quality === 'partial')
        || leftScores.coverage.quality === 'partial' || rightScores.coverage.quality === 'partial';

    return (
        <ThemedCard style={styles.card}>
            <SectionTitle>Compare</SectionTitle>

            <Text style={styles.compareSub}>
                {leftLabel} vs {rightLabel}
            </Text>

            <View style={styles.compareTable}>
                <View style={styles.compareHeader}>
                    <Text style={[styles.compareMetric, styles.compareHeaderText]}>Metric</Text>
                    <Text style={[styles.compareCol, styles.compareHeaderText]}>{leftLabel}</Text>
                    <Text style={[styles.compareCol, styles.compareHeaderText]}>{rightLabel}</Text>
                    <Text style={[styles.compareCol, styles.compareHeaderText]}>Δ</Text>
                </View>

                {coveredMetrics.map(metric => (
                    <View style={styles.compareRow} key={metric.label}>
                        <Text style={styles.compareMetric}>{metric.label}</Text>
                        <Text style={styles.compareCol}>{comparisonValue(metric.a, metric.left.quality, metric.suffix)}</Text>
                        <Text style={styles.compareCol}>{comparisonValue(metric.b, metric.right.quality, metric.suffix)}</Text>
                        <Text style={styles.compareCol}>
                            {coveredDelta(metric.a, metric.b, metric.left.quality === 'complete' && metric.right.quality === 'complete', metric.suffix)}
                        </Text>
                    </View>
                ))}

                <View style={styles.compareRow}>
                    <Text style={styles.compareMetric}>Started win %</Text>
                    <Text style={styles.compareCol}>{formatStat(left.legWinByStarting.startedPct, '%')}</Text>
                    <Text style={styles.compareCol}>{formatStat(right.legWinByStarting.startedPct, '%')}</Text>
                    <Text style={styles.compareCol}>{coveredDelta(left.legWinByStarting.startedPct, right.legWinByStarting.startedPct, true, '%')}</Text>
                </View>

                <View style={styles.compareRow}>
                    <Text style={styles.compareMetric}>Not-started win %</Text>
                    <Text style={styles.compareCol}>{formatStat(left.legWinByStarting.notStartedPct, '%')}</Text>
                    <Text style={styles.compareCol}>{formatStat(right.legWinByStarting.notStartedPct, '%')}</Text>
                    <Text style={styles.compareCol}>{coveredDelta(left.legWinByStarting.notStartedPct, right.legWinByStarting.notStartedPct, true, '%')}</Text>
                </View>

                <View style={styles.compareRow}>
                    <Text style={styles.compareMetric}>180s</Text>
                    <Text style={styles.compareCol}>{recordedCount(leftScores.count180s, leftScores.coverage)}{leftScores.coverage.quality === 'partial' ? '*' : ''}</Text>
                    <Text style={styles.compareCol}>{recordedCount(rightScores.count180s, rightScores.coverage)}{rightScores.coverage.quality === 'partial' ? '*' : ''}</Text>
                    <Text style={styles.compareCol}>{scoresComplete ? leftScores.count180s - rightScores.count180s : '—'}</Text>
                </View>
            </View>
            {partial && (
                <StatsNote>* Partial coverage. Differences require complete data for both periods.</StatsNote>
            )}
        </ThemedCard>
    );
}

export default function PlayerStatsScreen({ route, navigation }: Props) {
    const theme = useAppTheme();
    const styles = useThemeMemo(() => createStyles(theme), [theme]);
    const { playerId } = route.params;

    const matches = useGameStore((s) => s.matches);
    const players = useGameStore((s) => s.players);

    const player = players.find((p) => p.id === playerId);

    const [selectedWindow, setSelectedWindow] = useState<StatsWindowKey>('allTime');
    const [compareMode, setCompareMode] = useState(false);
    const [compareWindow, setCompareWindow] = useState<StatsWindowKey>('last30d');

    if (!player) {
        return (
            <View style={styles.center}>
                <Text style={{ color: theme.foreground }}>Player not found.</Text>
            </View>
        );
    }

    const statsByWindow = getPlayerStatsByWindow(matches, players, playerId);

    const primaryStats = statsByWindow[selectedWindow];
    const secondaryStats = statsByWindow[compareWindow];

    const emoji = player.flag ? getFlagEmoji(player.flag) : '';
    const country = player.flag ? getCountryName(player.flag) : undefined;

    return (
        <ScrollView contentContainerStyle={styles.container}>
            <ThemedCard style={styles.heroCard}>
                <View style={{ flex: 1 }}>
                    <Text style={styles.heroTitle}>
                        {emoji ? `${emoji} ` : ''}
                        {player.name}
                        {player.nickname ? ` (${player.nickname})` : ''}
                    </Text>
                    <Text style={styles.heroSub}>{country ? country : 'No country selected'}</Text>
                </View>

                <Pressable
                    onPress={() => navigation.navigate('Players')}
                    style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.88 }]}
                >
                    <Text style={styles.backButtonText}>Players</Text>
                </Pressable>
            </ThemedCard>

            <ThemedCard style={styles.card}>
                <SectionTitle>Time Window</SectionTitle>

                <View style={styles.pillRow}>
                    {(['lastSession', 'last7d', 'last30d', 'allTime'] as StatsWindowKey[]).map((windowKey) => (
                        <Pill
                            key={windowKey}
                            label={WINDOW_LABELS[windowKey]}
                            selected={selectedWindow === windowKey}
                            onPress={() => {
                                setSelectedWindow(windowKey);
                                if (compareMode && compareWindow === windowKey) {
                                    setCompareWindow(windowKey === 'allTime' ? 'last30d' : 'allTime');
                                }
                            }}
                        />
                    ))}
                </View>

                <Pressable
                    onPress={() => setCompareMode((prev) => !prev)}
                    style={({ pressed }) => [
                        styles.compareButton,
                        compareMode && styles.compareButtonActive,
                        pressed && { opacity: 0.88 },
                    ]}
                >
                    <Text style={[styles.compareButtonText, compareMode && styles.compareButtonTextActive]}>
                        {compareMode ? 'Hide Compare' : 'Compare'}
                    </Text>
                </Pressable>

                {compareMode && (
                    <>
                        <Text style={styles.compareHelper}>Compare against</Text>
                        <View style={styles.pillRow}>
                            {(['lastSession', 'last7d', 'last30d', 'allTime'] as StatsWindowKey[]).map((windowKey) => (
                                <Pill
                                    key={windowKey}
                                    label={WINDOW_LABELS[windowKey]}
                                    selected={compareWindow === windowKey}
                                    onPress={() => setCompareWindow(windowKey)}
                                />
                            ))}
                        </View>
                    </>
                )}
            </ThemedCard>

            <SummaryCard stats={primaryStats} />
            <WinRateCard stats={primaryStats} />
            <CheckoutCard stats={primaryStats} />
            <DoublesCard landings={primaryStats.doubles} />
            <HighlightsCard stats={primaryStats} />

            {compareMode && (
                <CompareCard
                    leftLabel={WINDOW_LABELS[selectedWindow]}
                    rightLabel={WINDOW_LABELS[compareWindow]}
                    left={primaryStats}
                    right={secondaryStats}
                />
            )}
        </ScrollView>
    );
}

const createStyles = (theme: ThemeTokens) => StyleSheet.create({
    container: {
        padding: 16,
        gap: 14,
        backgroundColor: theme.background,
    },
    center: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: theme.background,
    },

    heroCard: {
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 18,
        padding: 16,
        backgroundColor: theme.surface,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    heroTitle: {
        fontSize: 24,
        fontWeight: '900',
        color: theme.foreground,
    },
    heroSub: {
        marginTop: 2,
        fontSize: 13,
        color: theme.muted,
    },
    backButton: {
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 999,
        paddingHorizontal: 14,
        paddingVertical: 9,
        backgroundColor: theme.surface,
    },
    backButtonText: {
        color: theme.foreground,
        fontWeight: '800',
        fontSize: 12,
    },

    card: {
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 18,
        padding: 16,
        backgroundColor: theme.surface,
        gap: 12,
    },

    sectionTitle: {
        fontSize: 15,
        fontWeight: '900',
        color: theme.foreground,
    },

    pillRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    pill: {
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 999,
        paddingHorizontal: 14,
        paddingVertical: 9,
        backgroundColor: theme.surface,
    },
    pillSelected: {
        backgroundColor: theme.accent,
        borderColor: theme.accent,
    },
    pillText: {
        color: theme.foreground,
        fontWeight: '800',
        fontSize: 12,
    },
    pillTextSelected: {
        color: theme.onAccent,
    },

    compareButton: {
        alignSelf: 'flex-start',
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 999,
        paddingHorizontal: 14,
        paddingVertical: 10,
        backgroundColor: theme.surface,
    },
    compareButtonActive: {
        borderColor: theme.accent,
        backgroundColor: theme.accent,
    },
    compareButtonText: {
        color: theme.foreground,
        fontWeight: '900',
        fontSize: 13,
    },
    compareButtonTextActive: {
        color: theme.onAccent,
    },
    compareHelper: {
        fontSize: 12,
        color: theme.muted,
        fontWeight: '700',
    },

    summaryGrid: {
        flexDirection: 'row',
        gap: 10,
    },
    bigStatCard: {
        flex: 1,
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 14,
        padding: 14,
        backgroundColor: theme.background,
    },
    bigStatValue: {
        fontSize: 30,
        fontWeight: '900',
        color: theme.foreground,
    },
    bigStatLabel: {
        marginTop: 2,
        fontSize: 13,
        color: theme.muted,
        fontWeight: '700',
    },
    highlightRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    highlightChip: {
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 14,
        paddingHorizontal: 12,
        paddingVertical: 10,
        backgroundColor: theme.surface,
        minWidth: 80,
    },
    highlightChipValue: {
        fontSize: 18,
        fontWeight: '900',
        color: theme.foreground,
    },
    highlightChipLabel: {
        marginTop: 2,
        fontSize: 11,
        color: theme.muted,
        fontWeight: '700',
    },

    metricRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: 12,
    },
    metricLabel: {
        flex: 1,
        fontSize: 14,
        color: theme.foreground,
        fontWeight: '700',
    },
    metricValue: {
        fontSize: 14,
        color: theme.foreground,
        fontWeight: '800',
        textAlign: 'right',
    },

    emptyText: {
        color: theme.muted,
        fontSize: 13,
    },

    compareSub: {
        color: theme.muted,
        fontSize: 13,
        fontWeight: '700',
    },
    compareTable: {
        gap: 8,
    },
    compareHeader: {
        flexDirection: 'row',
        gap: 8,
        paddingBottom: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.border,
    },
    compareRow: {
        flexDirection: 'row',
        gap: 8,
    },
    compareMetric: {
        flex: 1.6,
        fontSize: 13,
        fontWeight: '700',
        color: theme.foreground,
    },
    compareCol: {
        flex: 1,
        fontSize: 13,
        fontWeight: '800',
        color: theme.foreground,
        textAlign: 'right',
    },
    compareHeaderText: {
        color: theme.muted,
        fontSize: 12,
        fontWeight: '900',
    },
});

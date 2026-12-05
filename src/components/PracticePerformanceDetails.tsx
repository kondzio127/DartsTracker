import React, { useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';
import { describePracticeTarget, formatAccuracy, practiceLandingGroups, type PracticePlayerStats } from './practicePerformancePresentation';

const radius = 38;
const circumference = 2 * Math.PI * radius;

function OutcomeSummary({ stats }: { stats: PracticePlayerStats }) {
    const theme = useAppTheme();
    const accuracy = stats.accuracy;
    const attempts = stats.attempts;
    const outcomeLabel = accuracy === null ? 'Target-hit accuracy unavailable' : `${formatAccuracy(accuracy)} target-hit accuracy`;
    return <View style={[styles.summary, { backgroundColor: theme.selectedSurface }]}>
        <View style={styles.ringBlock} testID="practice-accuracy-summary">
            <View style={styles.ring} accessible accessibilityLabel={outcomeLabel}>
                <Svg width={88} height={88} viewBox="0 0 88 88" aria-hidden accessible={false}>
                    <Circle cx={44} cy={44} r={radius} stroke={theme.border} strokeWidth={7} fill="none" />
                    {accuracy !== null && accuracy > 0 && <Circle cx={44} cy={44} r={radius} fill="none" stroke={theme.accent} strokeWidth={7}
                        strokeDasharray={[circumference, circumference]} strokeDashoffset={circumference * (1 - accuracy)}
                        transform="rotate(-90 44 44)" testID="practice-accuracy-arc" />}
                </Svg>
                <View pointerEvents="none" aria-hidden accessible={false} style={styles.ringValue}>
                    <Text style={styles.rate}>{formatAccuracy(accuracy)}</Text>
                </View>
            </View>
            <Text style={[styles.metricLabel, styles.centered]}>Target-hit accuracy</Text>
        </View>
        <View style={styles.summaryCopy}>
            <Text testID="practice-darts-per-target" style={styles.metricValue}>{stats.dartsPerCompletedTarget?.toFixed(2) ?? '—'}</Text>
            <Text style={styles.metricLabel}>Darts per completed target</Text>
            <Text testID="practice-outcome-counts" style={{ color: theme.muted }}>
                {accuracy !== null
                    ? `${stats.hits} hit · ${attempts - stats.hits} unsuccessful`
                    : stats.coverage === 'complete' ? 'No recorded attempts' : 'No verified target outcomes'}
            </Text>
        </View>
    </View>;
}

function TargetGrid({ stats }: { stats: PracticePlayerStats }) {
    const theme = useAppTheme();
    const { fontScale } = useWindowDimensions();
    const columns = fontScale > 1.25 ? 4 : 5;
    const [selected, setSelected] = useState(() => stats.byTarget.find(target => target.attempts > 0)?.target ?? 1);
    const selection = describePracticeTarget(stats.byTarget[selected - 1], stats.coverage);
    return <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Accuracy by intended target</Text>
        <View style={styles.grid}>
            {Array.from({ length: Math.ceil(stats.byTarget.length / columns) }, (_, row) =>
                <View key={row} style={styles.gridRow}>
                    {stats.byTarget.slice(row * columns, row * columns + columns).map(target => {
                        const active = selected === target.target;
                        const copy = describePracticeTarget(target, stats.coverage);
                        return <Pressable key={target.target} testID={`practice-target-cell-${target.target}`} accessibilityRole="button"
                            accessibilityLabel={active ? `${copy.accessibleLabel}, selected` : copy.accessibleLabel} accessibilityState={{ selected: active }}
                            onPress={() => setSelected(target.target)} style={({ pressed }) => [styles.cell, {
                                backgroundColor: active ? theme.selectedSurface : theme.surfaceRaised,
                                borderColor: active ? theme.accent : theme.border, opacity: pressed ? 0.8 : 1,
                            }]}>
                            <Text style={styles.targetNumber}>{target.target}</Text>
                            <Text style={[styles.cellRate, { color: target.attempts ? theme.foreground : theme.muted }]}>{copy.compactAccuracy}</Text>
                            <View testID={target.accuracy === null ? 'target-accuracy-unavailable' : 'target-accuracy-track'}
                                aria-hidden accessible={false} style={[styles.cellTrack, target.accuracy === null
                                    ? { borderColor: theme.muted, borderWidth: 1, borderStyle: 'dashed' }
                                    : { backgroundColor: theme.background }]}>
                                {target.accuracy !== null && <View testID="target-accuracy-fill" style={[styles.cellFill, {
                                    backgroundColor: theme.accent, width: `${target.accuracy * 100}%`,
                                }]} />}
                            </View>
                        </Pressable>;
                    })}
                </View>)}
        </View>
        <View style={[styles.selected, { borderLeftColor: theme.accent, backgroundColor: theme.selectedSurface }]}>
            <Text testID="practice-target-readout" accessibilityLiveRegion="polite" style={styles.selectedText}>
                Target {selected} · {selection.description}{selection.accuracy === '—' ? '' : ` · ${selection.accuracy}`}
            </Text>
        </View>
        {stats.byTarget.some(target => target.attempts === 0) && <Text style={[styles.gridKey, { color: theme.muted }]}>
            — {stats.coverage === 'complete' ? 'Unattempted' : 'No verified attempts'}
        </Text>}
    </View>;
}

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
    const [expanded, setExpanded] = useState(false);
    const theme = useAppTheme();
    return <View style={[styles.disclosure, { borderColor: theme.border }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} aria-expanded={expanded}
            onPress={() => setExpanded(value => !value)} style={styles.trigger}>
            <Text style={styles.heading}>{expanded ? '▾' : '▸'} {label}</Text>
        </Pressable>
        {expanded && children}
    </View>;
}

function LandingDistribution({ stats }: { stats: PracticePlayerStats }) {
    const { detailed } = stats;
    const theme = useAppTheme();
    return <View style={styles.section}>
        <Text>Detailed-entry target-hit accuracy · {formatAccuracy(detailed.accuracy)}</Text>
        {detailed.attempts === 0 ? <Text style={{ color: theme.muted }}>Exact landing analytics are unavailable.</Text> : <>
            <Text>Off-target landings · {stats.offTarget} · Neighbouring numbers · {detailed.neighboring}</Text>
            <View style={styles.section} testID="practice-landing-distribution">
                {practiceLandingGroups(stats).map(group => <View key={group.label} style={styles.distributionRow}>
                    <Text style={styles.distributionLabel}>{group.label}</Text>
                    <View aria-hidden accessible={false} style={[styles.track, styles.distributionTrack, { backgroundColor: theme.border }]}>
                        <View style={[styles.fill, { backgroundColor: theme.accent, width: `${group.count / detailed.attempts * 100}%` }]} />
                    </View>
                    <Text style={styles.distributionCount}>{group.count}</Text>
                </View>)}
            </View>
            <Disclosure label="Exact landings">
                <View style={styles.exact} testID="practice-exact-landings">
                    {detailed.landings.map(([landing, count]) => <Text key={landing} style={[styles.landmark, { backgroundColor: theme.surfaceRaised }]}>
                        {landing} · {count}
                    </Text>)}
                </View>
            </Disclosure>
        </>}
    </View>;
}

export default function PracticePerformanceDetails({ id, stats }: { id: string; stats: PracticePlayerStats }) {
    const theme = useAppTheme();
    const { detailed, quick } = stats;
    return <View testID={`practice-performance-${id}`} style={styles.details}>
        <OutcomeSummary stats={stats} />
        {stats.coverage !== 'complete' && <Text style={{ color: theme.muted }}>
            Target-outcome coverage · {stats.attempts} of {stats.recorded} known attempts.
        </Text>}
        <TargetGrid stats={stats} />
        <View style={styles.section} testID="practice-landing-coverage">
            <Text accessibilityRole="header" style={styles.heading}>Detailed-landing coverage</Text>
            <Text>{detailed.attempts}/{stats.recorded} recorded · {formatAccuracy(detailed.coverage)}</Text>
            <View aria-hidden accessible={false} style={[styles.track, { backgroundColor: theme.border }]}>
                <View style={[styles.fill, { backgroundColor: theme.accent, width: `${(detailed.coverage ?? 0) * 100}%` }]} />
            </View>
            {detailed.attempts === 0 && <Text style={{ color: theme.muted }}>No detailed landings to display.</Text>}
        </View>
        {quick.attempts > 0 && <Disclosure label="Quick outcomes">
            <Text>Quick · {quick.hits} reported hits · {quick.missedTarget} missed targets</Text>
        </Disclosure>}
        <Disclosure label="Landing distribution"><LandingDistribution stats={stats} /></Disclosure>
    </View>;
}

const styles = StyleSheet.create({
    details: { gap: 14 },
    section: { gap: 6 },
    heading: { fontSize: 14, fontWeight: '700' },
    summary: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', borderRadius: 12, padding: 9, gap: 10 },
    ringBlock: { flexBasis: 102, alignItems: 'center', gap: 3 },
    ring: { width: 88, height: 88 },
    ringValue: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
    rate: { fontSize: 17, fontWeight: '800' },
    summaryCopy: { flexGrow: 1, flexBasis: 104, gap: 3 },
    metricValue: { fontSize: 26, fontWeight: '800' },
    metricLabel: { fontSize: 12, fontWeight: '700' },
    centered: { textAlign: 'center' },
    grid: { gap: 4 },
    gridRow: { flexDirection: 'row', gap: 4 },
    cell: { flex: 1, minHeight: 46, paddingVertical: 4, paddingHorizontal: 1, borderWidth: 1, borderRadius: 8,
        alignItems: 'center', justifyContent: 'center' },
    targetNumber: { fontWeight: '800' },
    cellRate: { fontSize: 11, fontWeight: '600', textAlign: 'center' },
    cellTrack: { height: 4, borderRadius: 2, alignSelf: 'stretch', marginHorizontal: 4, marginTop: 2, overflow: 'hidden' },
    cellFill: { height: '100%', borderRadius: 2 },
    gridKey: { fontSize: 12 },
    selected: { minHeight: 43, padding: 7, borderLeftWidth: 3, borderRadius: 7, justifyContent: 'center' },
    selectedText: { fontWeight: '700' },
    track: { height: 6, borderRadius: 4 },
    fill: { height: 6, borderRadius: 4 },
    disclosure: { borderTopWidth: StyleSheet.hairlineWidth, gap: 5 },
    trigger: { minHeight: 44, justifyContent: 'center' },
    distributionRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    distributionLabel: { flex: 2 },
    distributionTrack: { flex: 1 },
    distributionCount: { minWidth: 22, textAlign: 'right', fontWeight: '700' },
    exact: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
    landmark: { paddingVertical: 4, paddingHorizontal: 7, borderRadius: 6 },
});

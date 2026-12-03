import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DartLanding } from '../types/scoring';
import { useAppTheme } from '../theme/useAppTheme';

export function landingLabel(landing: DartLanding) {
    if (landing.kind === 'miss') return 'Miss';
    if (landing.kind === 'bull') return landing.multiplier === 2 ? 'Bull' : '25';
    return ['S', 'D', 'T'][landing.multiplier - 1] + landing.segment;
}

export type VisitCardDart = { notation: string; score: number };

export default function DartboardVisitCards({ darts, compact = false, totalLabel = 'Visit total' }: {
    darts: readonly VisitCardDart[]; compact?: boolean; totalLabel?: string;
}) {
    const theme = useAppTheme();
    const total = darts.reduce((sum, dart) => sum + dart.score, 0);
    return (
        <View style={[styles.summary, compact && styles.compactSummary]}>
            <View style={compact ? styles.compactTotal : styles.totalRow} accessibilityLiveRegion="polite">
                <Text style={[styles.totalLabel, compact && styles.dartLabel, { color: theme.foreground }]}>{totalLabel}</Text>
                <Text testID="dartboard-total" style={[styles.total, compact && styles.compactValue, { color: theme.accent }]}>{total}</Text>
            </View>
            <View style={[styles.dartCards, compact && styles.compactCards]}>
                {[0, 1, 2].map(index => {
                    const dart = darts[index];
                    return (
                        <View key={index} testID={`dartboard-card-${index + 1}`}
                            style={[styles.dartCard, compact && styles.compactDart, { backgroundColor: theme.surfaceRaised }]}>
                            <Text style={[styles.dartLabel, { color: theme.muted }]}>Dart {index + 1}</Text>
                            <View style={styles.dartResult}>
                                <Text style={[styles.dartLanding, { color: theme.foreground }]}>{dart?.notation ?? '—'}</Text>
                                <Text style={[styles.dartScore, { color: theme.foreground }]}>{dart?.score ?? '—'}</Text>
                            </View>
                        </View>
                    );
                })}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    summary: { gap: 6 },
    compactSummary: { flexDirection: 'row-reverse', alignItems: 'stretch' },
    compactTotal: { flex: 1, minWidth: 0, paddingHorizontal: 4, justifyContent: 'center', alignItems: 'center' },
    compactValue: { fontSize: 22, lineHeight: 24 },
    compactCards: { flex: 3, minWidth: 0 },
    compactDart: { paddingHorizontal: 5, paddingVertical: 3, gap: 1 },
    totalRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
    totalLabel: { fontSize: 16, fontWeight: '700' },
    total: { fontSize: 28, lineHeight: 30, fontWeight: '800', fontVariant: ['tabular-nums'] },
    dartCards: { flexDirection: 'row', gap: 6 },
    dartCard: { flex: 1, minWidth: 0, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, gap: 3 },
    dartLabel: { fontSize: 11, fontWeight: '600' },
    dartResult: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 3 },
    dartLanding: { fontSize: 13, fontWeight: '600' },
    dartScore: { fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
});

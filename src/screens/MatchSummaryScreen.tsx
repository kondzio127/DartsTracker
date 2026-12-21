import React, { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ScrollView, View, StyleSheet, Pressable } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore, getX01ConfirmationStatus, subscribeX01ConfirmationStatus } from '../store/gameStore';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../theme/ThemedButton';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';
import { getFlagEmoji } from '../utils/flags';
import { matchSummary, visitRanges } from '../utils/matchSummary';
import VisitStatsMetrics, { checkoutConversionHelp, formatStat, StatsNote } from '../components/VisitStatsMetrics';

type Props = NativeStackScreenProps<RootStackParamList, 'MatchSummary'>;
type Result = ReturnType<typeof matchSummary>['results'][number];

function Distribution({ results, winner }: { results: Result[]; winner: Result }) {
    const t = useAppTheme();
    const [selected, select] = useState<string>();
    const player = results.find(r => r.id === selected) ?? winner;
    const peak = Math.max(...player.counts);
    return <View style={[s.panel, { backgroundColor: t.surface }]}>
        <Text accessibilityRole="header" style={s.heading}>Visit distribution</Text>
        <StatsNote>Visits by points scored · Busts count as zero</StatsNote>
        {results.length > 1 && <View style={[s.row, { flexWrap: 'wrap' }]}>
            {results.map(r => {
                const active = r === player;
                return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} key={r.id}
                    onPress={() => select(r.id)} style={[s.chip, { backgroundColor: active ? t.accent : t.surfaceRaised }]}>
                    <Text style={{ color: active ? t.onAccent : t.foreground, fontWeight: '700' }}>{r.name}</Text>
                </Pressable>;
            })}
        </View>}
        {peak ? visitRanges.map((range, i) => {
            const count = player.counts[i];
            return <View key={range} style={s.row} accessible
                accessibilityLabel={player.name + ', ' + range + ' points, ' + count + (count === 1 ? ' visit' : ' visits')}>
                <Text style={{ minWidth: 68, fontSize: 13 }}>{range}</Text>
                <View style={[s.track, { backgroundColor: t.background }]}>
                    <View style={{ width: `${count / peak * 100}%`, height: 10, backgroundColor: t.accent, borderRadius: 5 }} />
                </View>
                <Text style={s.count}>{count}</Text>
            </View>;
        }) : <Text>No recorded scores for this player.</Text>}
        {!!player.stats.scoringVisits.coverage.excluded && <StatsNote>Unrecorded scores excluded.</StatsNote>}
    </View>;
}

export default function MatchSummaryScreen({ route, navigation }: Props) {
    const { matchId, visitId, scoring } = route.params;
    const t = useAppTheme();
    const match = useGameStore(state => state.matches.find(item => item.id === matchId));
    const players = useGameStore(state => state.players);
    const checkout = useGameStore(state => state.checkout);
    const dismiss = useGameStore(state => state.dismissCheckout);
    const undo = useGameStore(state => state.undoCheckout);
    const check = useGameStore(state => state.checkX01Confirmation);
    const status = useSyncExternalStore(subscribeX01ConfirmationStatus, getX01ConfirmationStatus, getX01ConfirmationStatus);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const summary = useMemo(() => match && matchSummary(match, players), [match, players]);
    const ticket = checkout?.final && checkout.matchId === matchId && checkout.visitId === visitId ? checkout : undefined;
    const recovery = status.kind === 'recovery';
    const locked = busy || status.kind === 'saving';

    useLayoutEffect(() => navigation.addListener('beforeRemove', event => {
        const kind = getX01ConfirmationStatus().kind;
        if ((kind === 'saving' || kind === 'recovery') && ticket) event.preventDefault();
        else if (ticket) dismiss(ticket);
    }), [navigation, ticket, dismiss]);

    const done = () => {
        if (!navigation.isFocused() || locked || recovery) return;
        if (ticket) dismiss(ticket);
        navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
    };
    async function correct() {
        if (!navigation.isFocused() || !ticket || locked) return;
        setBusy(true);
        setFailed(false);
        const restored = recovery ? !!(await check()) : await undo(ticket);
        setBusy(false);
        if (!navigation.isFocused()) return;
        if (restored) navigation.replace('Scoreboard', scoring);
        else setFailed(true);
    }
    const winner = summary?.winner;
    if (!match || !winner || !summary) return <View style={s.panel}>
        <Text>{locked ? 'Restoring visit…' : 'Match result unavailable.'}</Text>
        {!locked && <Button label="Done" onPress={done} />}
    </View>;
    const { results } = summary;
    const flag = getFlagEmoji(winner.flag);
    const format = (match.bestOfLegs ?? 1) > 1 ? 'Best of ' + match.bestOfLegs : 'Single leg';
    const maxAverage = Math.max(1, ...results.map(r => r.stats.average.value ?? 0));
    const metrics = [
        ['3-dart avg', formatStat(winner.stats.average.value)],
        ['First nine', formatStat(winner.stats.first9.value)],
        ['High visit', winner.high ?? '—'],
    ] as const;
    return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: t.background }}>
        <ScrollView contentContainerStyle={s.scroll}>
            <View style={s.column}>
                <View style={[s.panel, { backgroundColor: t.surface, borderTopColor: t.accent, borderTopWidth: 4 }]}>
                    <View style={s.row}>
                        <View style={{ flex: 1, gap: 5 }}>
                            <Text style={[s.kicker, { color: t.accent }]}>X01  ·  {match.startScore}  /  {format.toUpperCase()}</Text>
                            <Text accessibilityRole="header" style={s.winner}>Winner: {winner.name}{flag ? ' ' + flag : ''}</Text>
                            <Text style={{ color: t.muted }}>{winner.wins} {winner.wins === 1 ? 'leg' : 'legs'} won · {match.legs.length} played</Text>
                        </View>
                        <View style={[s.ring, { borderColor: t.accent, backgroundColor: t.background }]}>
                            <Text style={s.number}>{winner.finish ?? '—'}</Text>
                            <Text style={{ color: t.muted, fontSize: 11 }}>High out</Text>
                        </View>
                    </View>
                    <View style={s.row}>
                        {metrics.map(([label, value]) => <View key={label} style={[s.tile, { backgroundColor: t.surfaceRaised }]}>
                            <Text style={s.number}>{value}</Text>
                            <Text style={{ color: t.muted, fontSize: 12, textAlign: 'center' }}>{label}</Text>
                        </View>)}
                    </View>
                    {[winner.stats.average, winner.stats.first9, winner.stats.scoringVisits].some(v => v.coverage.quality === 'partial')
                        && <StatsNote>Partial evidence · Recorded visits only</StatsNote>}
                </View>

                <View style={[s.panel, { backgroundColor: t.surface }]}>
                    <Text style={s.heading} accessibilityRole="header">{results.length > 1 ? 'Final score' : 'Match performance'}</Text>
                    <View style={s.row}>
                        <Text style={[s.label, { color: t.muted }]}>Player</Text>
                        {['Legs', 'Avg', 'High', 'Out'].map(title => <Text key={title} style={[s.cell, { color: t.muted }]}>{title}</Text>)}
                    </View>
                    {results.map(r => <View key={r.id} style={s.row}>
                        <Text style={[s.label, { color: r === winner ? t.accent : t.foreground }]}>{r.name}</Text>
                        {[r.wins, formatStat(r.stats.average.value), r.high, r.finish].map((v, i) =>
                            <Text key={i} style={[s.cell, { fontWeight: '700' }]}>{v ?? '—'}</Text>)}
                    </View>)}
                    <StatsNote>Avg per 3 darts · High visit · Highest checkout</StatsNote>
                </View>
                <Distribution results={results} winner={winner} />
                <Text style={s.heading} accessibilityRole="header">Player performance</Text>
                <StatsNote>{checkoutConversionHelp}</StatsNote>
                {results.map(({ id, name, stats }) => {
                    const m = stats.scoringVisits;
                    return <View key={id} style={[s.panel, { backgroundColor: t.surface }]}>
                        <Text style={s.heading}>{name}</Text>
                        <View style={{ height: 10, borderRadius: 5, backgroundColor: t.background }}>
                            <View style={{ height: 10, borderRadius: 5, backgroundColor: t.accent,
                                width: `${100 * (stats.average.value ?? 0) / maxAverage}%` }} />
                        </View>
                        <VisitStatsMetrics stats={stats} />
                        <Text>Best leg: {stats.bestLeg ? stats.bestLeg.dartsThrown + ' darts' : '—'}</Text>
                        <Text>100+  {m.coverage.usable ? m.count100Plus : '—'}     140+  {m.coverage.usable ? m.count140Plus : '—'}     180s  {m.coverage.usable ? m.count180s : '—'}</Text>
                        {m.coverage.excluded > 0 && <StatsNote>Incomplete visit scores</StatsNote>}
                    </View>;
                })}
            </View>
        </ScrollView>
        <View style={[s.footer, { backgroundColor: t.surface, borderColor: t.border }]}>
            {recovery || failed ? <Text accessibilityRole="alert">{recovery
                ? 'Save uncertain. Check before continuing.' : 'Could not restore the visit. Check the result and try again.'}</Text> : null}
            <View style={[s.row, { width: '100%', maxWidth: 620 }]}>
                {ticket && <Button label={recovery ? 'Check Save' : locked ? 'Restoring…' : 'Undo Last Dart'}
                    variant="secondary" disabled={locked} onPress={correct} style={{ flex: 1.5 }} />}
                <Button label="Done" onPress={done} disabled={locked || recovery} style={{ flex: 1 }} />
            </View>
            <Button label="View Match Details" variant="ghost" disabled={locked || recovery}
                onPress={() => navigation.navigate('MatchDetail', { matchId })} />
        </View>
    </SafeAreaView>;
}

const s = StyleSheet.create({
    scroll: { padding: 14, alignItems: 'center' },
    column: { width: '100%', maxWidth: 620, gap: 12 },
    panel: { borderRadius: 18, padding: 15, gap: 9 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    heading: { fontSize: 18, fontWeight: '800' },
    kicker: { fontSize: 12, letterSpacing: 1, fontWeight: '800' },
    winner: { fontSize: 25, fontWeight: '900' },
    ring: { minWidth: 78, minHeight: 78, borderWidth: 3, borderRadius: 50, justifyContent: 'center', alignItems: 'center' },
    number: { fontSize: 23, fontWeight: '800', fontVariant: ['tabular-nums'] },
    tile: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 12, gap: 3 },
    label: { flex: 1.8, fontSize: 14, fontWeight: '700' },
    cell: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'], fontSize: 13 },
    track: { flex: 1, borderRadius: 6, height: 10 },
    count: { minWidth: 28, textAlign: 'right', fontWeight: '700' },
    chip: { paddingHorizontal: 14, paddingVertical: 11, borderRadius: 22, maxWidth: '100%' },
    footer: { paddingTop: 10, paddingHorizontal: 14, paddingBottom: 16, borderTopWidth: 1, alignItems: 'center' },
});

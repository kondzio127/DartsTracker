import { afterSave } from '../store/afterSave';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { formatAccuracy, PracticeFrame, PracticeIcon, PracticeSaveNotice, practiceStyles, usePracticeState } from '../components/PracticePresentation';
import PracticePerformanceDetails from '../components/PracticePerformanceDetails';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore } from '../store/gameStore';
import Button from '../theme/ThemedButton';
import Card from '../theme/ThemedCard';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';
import { getPracticePlayerStats } from '../utils/practiceStats';

type Props = NativeStackScreenProps<RootStackParamList, 'PracticeResults'>;

export default function PracticeResultsScreen({ navigation, route }: Props) {
    const { sessionId, review } = route.params;
    const { data, writable, locked } = usePracticeState();
    const theme = useAppTheme();
    const session = data?.history.find(item => item.id === sessionId);
    const change = useGameStore(state => state.changePractice);
    const players = useGameStore(state => state.players);
    const [details, setDetails] = useState<string>();
    const [expanded, setExpanded] = useState(false);
    const playerName = (id: string) => players.find(player => player.id === id)?.name ?? 'Unknown player';
    const editable = review && writable && data?.reviewSessionId === sessionId;
    if (!session) return <PracticeFrame><Text>Practice result unavailable.</Text></PracticeFrame>;
    const winner = session.status === 'completed' ? session.winnerPlayerId : undefined;
    const status = winner ? 'Completed session' : session.status === 'abandoned' ? 'Abandoned session' : 'Result status unavailable';
    const standings = session.playerIds.map(id => ({ id, stats: getPracticePlayerStats(session, id) }))
        .sort((left, right) => Number(right.id === winner) - Number(left.id === winner) || right.stats.targetsCompleted - left.stats.targetsCompleted);
    const detail = standings.find(entry => entry.id === details) ?? standings[0];

    return (
        <PracticeFrame>
            <Card style={[practiceStyles.card, { borderLeftWidth: 4, borderLeftColor: winner ? theme.success : theme.warning }]}>
                <View style={styles.hero}>
                    <PracticeIcon />
                    <View style={styles.heroCopy}>
                        <Text testID="practice-result-status" style={[practiceStyles.eyebrow, { color: winner ? theme.success : theme.warning }]}>{status}</Text>
                        <Text accessibilityRole="header" style={practiceStyles.title}>{winner ? `${playerName(winner)} wins` : 'Around the Clock'}</Text>
                        <Text style={{ color: theme.muted }}>Standard Around the Clock · 1–20</Text>
                    </View>
                </View>
            </Card>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Final standings</Text>
                {standings.map(({ id, stats }, index) => <View key={id} testID="practice-result-player" style={[styles.standing,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: theme.border }]}>
                    <Text style={styles.player}>{playerName(id)}</Text>
                    <View style={styles.metrics}>
                        <Metric label={stats.coverage === 'complete' ? 'Targets' : 'Verified targets'} value={`${stats.targetsCompleted}/20`} />
                        <Metric label={stats.coverage === 'complete' ? 'Darts' : 'Known darts'} value={String(stats.recorded)} />
                        <Metric label="Target-hit accuracy" value={formatAccuracy(stats.accuracy)} />
                    </View>
                </View>)}
            </Card>
            {editable && <View style={practiceStyles.row}>
                <Button label="Undo winning dart" variant="secondary" disabled={locked} style={practiceStyles.action} onPress={() => {
                    afterSave(change({ type: 'undo-winning', sessionId }), navigation, () => navigation.replace('PracticeLive', { sessionId }));
                }} />
                <Button label="Done" disabled={locked} style={practiceStyles.action} onPress={() => {
                    afterSave(change({ type: 'done', sessionId }), navigation, () => navigation.popTo('PracticeArena'));
                }} />
            </View>}
            <Card style={practiceStyles.card}>
                <Pressable accessibilityRole="button" accessibilityLabel="Performance details" aria-expanded={expanded}
                    accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={styles.detailsToggle}>
                    <Text style={practiceStyles.heading}>{expanded ? '▾' : '▸'} Performance details</Text>
                </Pressable>
                {expanded && detail && <>
                    {standings.length > 1 && <View style={practiceStyles.split}>
                        {standings.map(({ id }) => <Button key={id} label={`Details for ${playerName(id)}`}
                            variant={detail.id === id ? 'primary' : 'secondary'} onPress={() => setDetails(id)} />)}
                    </View>}
                    <PracticePerformanceDetails key={detail.id} id={detail.id} stats={detail.stats} />
                </>}
            </Card>
            {review && <PracticeSaveNotice />}
        </PracticeFrame>
    );
}

function Metric({ label, value }: { label: string; value: string }) {
    const theme = useAppTheme();
    return <View style={styles.metric}>
        <Text style={styles.value}>{value}</Text>
        <Text style={[styles.label, { color: theme.muted }]}>{label}</Text>
    </View>;
}

const styles = StyleSheet.create({
    hero: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    heroCopy: { flex: 1, gap: 4 },
    standing: { gap: 4, paddingTop: 8 },
    player: { fontWeight: '700' },
    metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
    metric: { flexGrow: 1, flexBasis: 70 },
    value: { fontSize: 20, fontWeight: '800' },
    label: { fontSize: 12 },
    detailsToggle: { minHeight: 44, justifyContent: 'center' },
});

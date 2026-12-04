import { useAppTheme } from '../theme/useAppTheme';
import Text from '../theme/ThemedText';
import ThemedCard from '../theme/ThemedCard';
import React, { useMemo } from 'react';
import { View, FlatList } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore } from '../store/gameStore';
import { getPlayerLegStats, getVisitDetails } from '../utils/stats';
import VisitStatsMetrics from '../components/VisitStatsMetrics';

type Props = NativeStackScreenProps<RootStackParamList, 'LegDetail'>;

export default function LegDetailScreen({ route }: Props) {
    const theme = useAppTheme();
    const { matchId, legId } = route.params;

    const matches = useGameStore(s => s.matches);
    const players = useGameStore(s => s.players);

    const match = matches.find(m => m.id === matchId);
    const leg = match?.legs.find(l => l.id === legId);

    const playerName = (id: string) => players.find(p => p.id === id)?.name ?? 'Unknown';

    const playerSummaries = useMemo(() => {
        if (!match || !leg) return [];
        return match.playerIds.map(pid => ({
            playerId: pid,
            name: playerName(pid),
            stats: getPlayerLegStats(leg, pid),
        }));
    }, [match, leg, players]);

    if (!match || !leg) {
        return (
            <View style={{ flex: 1, padding: 16, justifyContent: 'center' }}>
                <Text>Leg not found.</Text>
            </View>
        );
    }

    return (
        <View style={{ flex: 1, padding: 16, gap: 12 }}>
            <FlatList
                data={leg.visits}
                keyExtractor={(v) => v.id}
                ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
                ListHeaderComponent={(
                    <View style={{ gap: 10, marginBottom: 10 }}>
                        <Text style={{ fontSize: 20, fontWeight: '600' }}>Leg {leg.sequence}</Text>
                        <Text>Match start score: {match.startScore}</Text>
                        <Text>Started: {playerName(leg.startingPlayerId)}</Text>
                        <Text>Winner: {leg.winnerPlayerId ? playerName(leg.winnerPlayerId) : '—'}</Text>
                        <Text style={{ marginTop: 8, fontWeight: '700' }}>Per-player (this leg)</Text>
                        {playerSummaries.map(({ playerId, name, stats }) => (
                            <ThemedCard key={playerId} style={{ borderColor: theme.border, borderWidth: 1, borderRadius: 10, padding: 10, gap: 2 }}>
                                <Text style={{ fontWeight: '700' }}>{name}</Text>
                                <VisitStatsMetrics stats={stats} includeConversion={false} />
                                <Text>Visits: {stats.visits} | Recorded busts: {stats.outcomes.coverage.usable ? stats.outcomes.busts : '—'}</Text>
                                <Text>180s: {stats.scoringVisits.coverage.usable ? stats.scoringVisits.count180s : '—'} | 140–179: {stats.scoringVisits.coverage.usable
                                    ? stats.scoringVisits.count140Plus - stats.scoringVisits.count180s : '—'} | 100–139: {stats.scoringVisits.coverage.usable
                                    ? stats.scoringVisits.count100Plus - stats.scoringVisits.count140Plus : '—'}</Text>
                            </ThemedCard>
                        ))}
                        <Text style={{ marginTop: 8, fontWeight: '700' }}>Timeline</Text>
                    </View>
                )}
                renderItem={({ item, index }) => {
                    const visit = getVisitDetails(item);
                    return (
                        <ThemedCard style={{ borderColor: theme.border, borderWidth: 1, borderRadius: 10, padding: 10, gap: 2 }}>
                            <Text style={{ fontWeight: '700' }}>#{index + 1} — {playerName(item.playerId)}</Text>
                            <Text>
                                Score: {visit.credited ?? '—'}
                                {visit.outcome === 'bust' ? '  (BUST)' : ''}
                                {visit.outcome === 'checkout' ? '  (CHECKOUT)' : ''}
                            </Text>
                            <Text>Remaining after: {visit.remainingAfter ?? '—'}</Text>
                            <Text style={{ color: theme.muted }}>Darts: {visit.scores?.join(', ') ?? '—'}</Text>
                        </ThemedCard>
                    );
                }}
            />
        </View>
    );
}

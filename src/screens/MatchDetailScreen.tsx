import { useAppTheme } from '../theme/useAppTheme';
import Text from '../theme/ThemedText';
import ThemedCard from '../theme/ThemedCard';
import React from 'react';
import { View, FlatList } from 'react-native';
import { Pressable } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore } from '../store/gameStore';
import { getMatchWinnerId, getPlayerMatchStats } from '../utils/stats';
import VisitStatsMetrics, { checkoutConversionHelp, StatsNote } from '../components/VisitStatsMetrics';

type Props = NativeStackScreenProps<RootStackParamList, 'MatchDetail'>;

export default function MatchDetailScreen({ route, navigation }: Props) {
    const theme = useAppTheme();
    const { matchId } = route.params;

    const matches = useGameStore(s => s.matches);
    const players = useGameStore(s => s.players);


    const match = matches.find(m => m.id === matchId);

    const playerName = (id: string) => players.find(p => p.id === id)?.name ?? 'Unknown';

    if (!match) {
        return (
            <View style={{ flex: 1, padding: 16 }}>
                <Text>Match not found.</Text>
            </View>
        );
    }

    const winnerId = getMatchWinnerId(match);
    const winner = match.status === 'COMPLETED' && winnerId ? playerName(winnerId) : '—';

    return (
        <View style={{ flex: 1, padding: 16, gap: 12 }}>
            <FlatList
                data={match.legs}
                keyExtractor={(l) => l.id}
                ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
                ListHeaderComponent={(
                    <View style={{ gap: 10, marginBottom: 10 }}>
                        <Text style={{ fontSize: 20, fontWeight: '600' }}>Match Detail</Text>
                        <Text>Date: {new Date(match.createdAt).toLocaleString()}</Text>
                        <Text>Status: {match.status.replace('_', ' ')}</Text>
                        <Text>Mode: {match.mode}</Text>
                        <Text>Start score: {match.startScore}</Text>
                        <Text>Best of legs: {match.bestOfLegs ?? 1}</Text>
                        <Text>Winner: {winner}</Text>
                        <Text style={{ marginTop: 10, fontWeight: '700' }}>Player stats</Text>
                        <StatsNote>{checkoutConversionHelp}</StatsNote>
                        {match.playerIds.map(pid => (
                            <ThemedCard key={pid} style={{ borderColor: theme.border, borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 }}>
                                <Text style={{ fontWeight: '700' }}>{playerName(pid)}</Text>
                                <VisitStatsMetrics stats={getPlayerMatchStats(match, pid)} />
                                <Text>Legs won: {match.legWinsByPlayer?.[pid] ?? 0}</Text>
                            </ThemedCard>
                        ))}
                        <Text style={{ marginTop: 10, fontWeight: '700' }}>Legs</Text>
                    </View>
                )}
                renderItem={({ item }) => (
                    <Pressable
                        onPress={() => navigation.navigate('LegDetail', { matchId: match.id, legId: item.id })}
                        style={{ borderColor: theme.border, borderWidth: 1, borderRadius: 10, padding: 10 }}
                    >
                        <Text style={{ fontWeight: '700' }}>Leg {item.sequence}</Text>
                        <Text>Started: {playerName(item.startingPlayerId)}</Text>
                        <Text>Winner: {item.winnerPlayerId ? playerName(item.winnerPlayerId) : '—'}</Text>
                        <Text>Visits: {item.visits.length}</Text>
                        <Text style={{ marginTop: 6, color: theme.muted }}>Tap for details</Text>
                    </Pressable>
                )}
            />
        </View>
    );
}

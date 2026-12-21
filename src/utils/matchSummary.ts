import type { Match, Player } from '../types/domain';
import { aggregatePlayerStats, getMatchWinnerId, getVisitDetails } from './stats';

export const visitRanges = ['0–39', '40–59', '60–99', '100–139', '140–179', '180'];

export function matchSummary(match: Match, players: Player[]) {
    const winner = getMatchWinnerId(match);
    const results = match.playerIds.map(id => {
        const player = players.find(p => p.id === id);
        const stats = aggregatePlayerStats([match], players, id);
        const counts = visitRanges.map(() => 0);
        let high: number | null = null, finish: number | null = null;
        for (const leg of match.legs) for (const visit of leg.visits) {
            if (visit.playerId !== id) continue;
            const { credited, outcome } = getVisitDetails(visit);
            if (credited === null) continue;
            const bucket = [40, 60, 100, 140, 180, 181].findIndex(limit => credited < limit);
            if (bucket < 0) continue;
            counts[bucket]++;
            high = Math.max(high ?? 0, credited);
            if (outcome === 'checkout') finish = Math.max(finish ?? 0, credited);
        }
        return { id, name: player?.name ?? id, flag: player?.flag, stats, counts, high, finish,
            wins: match.legWinsByPlayer?.[id] ?? stats.legsWon };
    });
    return { results, winner: results.find(item => item.id === winner) };
}

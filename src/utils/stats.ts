import { computeDartScore, isCheckoutReachable } from '../engine/x01';
import type { DartMultiplier, Leg, Match, Player, Visit } from '../types/domain';

export type StatsWindowKey = 'lastSession' | 'last7d' | 'last30d' | 'allTime';

export interface StatsCoverage {
    quality: 'complete' | 'partial' | 'unavailable';
    usable: number;
    excluded: number;
}

export interface AverageStat {
    value: number | null;
    darts: number;
    coverage: StatsCoverage;
}

interface Conversion {
    successes: number;
    opportunities: number;
    pct: number | null;
}

interface CheckoutStats {
    overall: Conversion;
    from40to80: Conversion;
    from81to120: Conversion;
    from121to170: Conversion;
    coverage: StatsCoverage;
}

export interface DoubleLandings {
    bySegment: { segment: number; count: number }[];
    innerBull: number | null;
    coverage: StatsCoverage;
    incompleteVisits: number;
}

export interface VisitStats {
    visits: number;
    average: AverageStat;
    recordedDarts: { count: number | null; coverage: StatsCoverage };
    checkouts: CheckoutStats;
    outcomes: { checkouts: number; busts: number; coverage: StatsCoverage };
    scoringVisits: { count100Plus: number; count140Plus: number; count180s: number; coverage: StatsCoverage };
}

export interface BestLegStat {
    legId: string;
    matchId: string;
    startScore: number;
    dartsThrown: number;
    avg3Dart: number;
}

export interface PlayerAggregatedStats extends VisitStats {
    playerId: string;
    playerName?: string;
    matchesPlayed: number;
    legsPlayed: number;
    legsWon: number;
    first9: AverageStat;
    legWinByStarting: {
        legsStarted: number;
        legsStartedWon: number;
        startedPct: number | null;
        legsNotStarted: number;
        legsNotStartedWon: number;
        notStartedPct: number | null;
    };
    doubles: DoubleLandings;
    bestLeg?: BestLegStat;
    bestLegCoverage: StatsCoverage;
}

type Outcome = 'score' | 'bust' | 'checkout';
type Sample = { points: number; darts: number };
type StoredLanding = { segment: number; multiplier: DartMultiplier };
type InterpretedVisit = {
    rawScores: unknown;
    scores: number[] | null;
    credited: number | null;
    outcome: Outcome | null;
    start: number | null;
    sample: Sample | null;
    landings: (StoredLanding | null)[];
};

const legalScores = new Set([0, 25, 50]);
for (let segment = 1; segment <= 20; segment++) {
    legalScores.add(segment);
    legalScores.add(segment * 2);
    legalScores.add(segment * 3);
}

const sum = (values: number[]) => values.reduce((total, score) => total + score, 0);
const isRemaining = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function getRecordedScores(value: unknown): number[] | null {
    if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
    const scores = [...value];
    return scores.every(score => legalScores.has(score)) ? scores : null;
}

function readCredited(visit: Visit): number | null {
    const total = visit.totalScore;
    if (!isRemaining(total) || total > 180 || (visit.isBust === true && total !== 0)) return null;
    return total;
}

function readOutcome(visit: Visit, credited: number | null): Outcome | null {
    const { isBust, isCheckout, remainingAfter } = visit;
    if ((isBust != null && typeof isBust !== 'boolean') || (isCheckout != null && typeof isCheckout !== 'boolean')
        || (isBust === true && isCheckout === true)) return null;
    if (isCheckout === true) {
        if ((remainingAfter != null && remainingAfter !== 0)
            || (visit.totalScore != null && (credited === null || credited === 0))) return null;
        return 'checkout';
    }
    if (isBust === true) {
        if ((remainingAfter != null && (!isRemaining(remainingAfter) || remainingAfter < 2))
            || (visit.totalScore != null && credited !== 0)) return null;
        return 'bust';
    }
    if (isBust === false && isCheckout === false
        && (remainingAfter == null || (isRemaining(remainingAfter) && remainingAfter >= 2))) return 'score';
    return null;
}

function readStart(visit: Visit, outcome: Outcome | null, credited: number | null): number | null {
    const { remainingBefore, remainingAfter } = visit;
    if (!outcome || (remainingAfter != null && !isRemaining(remainingAfter))) return null;
    const fromFinish = outcome === 'checkout' ? 0 : remainingAfter;
    const derived = isRemaining(fromFinish) && credited !== null ? fromFinish + credited : null;
    const start = remainingBefore ?? derived;
    if (!isRemaining(start) || start < 2 || (derived !== null && start !== derived)) return null;
    if (outcome === 'bust' && isRemaining(remainingAfter) && start !== remainingAfter) return null;
    if (outcome === 'score' && isRemaining(remainingAfter) && remainingAfter > start) return null;
    return start;
}

function readLandings(visit: Visit, scores: number[]): (StoredLanding | null)[] {
    const { segments, multipliers } = visit;
    if (!Array.isArray(segments) || !Array.isArray(multipliers)
        || segments.length !== scores.length || multipliers.length !== scores.length) return [];
    return scores.map((score, index) => {
        const segment = segments[index];
        const multiplier = multipliers[index];
        if (multiplier !== 1 && multiplier !== 2 && multiplier !== 3) return null;
        if (segment === 0 && multiplier === 1 && score === 0) return { segment, multiplier };
        const numbered = Number.isInteger(segment) && segment >= 1 && segment <= 20;
        if (!numbered && !(segment === 25 && multiplier !== 3)) return null;
        return computeDartScore(segment, multiplier) === score ? { segment, multiplier } : null;
    });
}

function interpretVisit(visit: Visit): InterpretedVisit {
    const scores = getRecordedScores(visit.scores);
    const storedCredit = readCredited(visit);
    const reportedOutcome = readOutcome(visit, storedCredit);
    const landings = scores ? readLandings(visit, scores) : [];
    const finish = landings[landings.length - 1];
    // Test whether the last score could legally finish. Only stored, verified
    // landings can identify which ring was actually hit.
    const finalScore = scores?.[scores.length - 1];
    const impossibleFinish = reportedOutcome === 'checkout' && (
        (finish && finish.multiplier !== 2) || (finalScore !== undefined && !isCheckoutReachable(finalScore, 1))
    );
    const outcome = impossibleFinish ? null : reportedOutcome;
    const credited = outcome === 'bust' && visit.totalScore == null ? 0 : storedCredit;
    const conflictingScores = scores && credited !== null && outcome !== 'bust' && sum(scores) !== credited;
    const start = conflictingScores ? null : readStart(visit, outcome, credited);
    const sample = scores && credited !== null && !conflictingScores && (visit.isBust !== true || outcome === 'bust')
        ? { points: credited, darts: scores.length } : null;
    return { rawScores: visit.scores, scores, credited, outcome, start, sample, landings };
}

export function getVisitDetails(visit: Visit) {
    const { scores, credited, outcome } = interpretVisit(visit);
    return { scores, credited, outcome, remainingAfter: isRemaining(visit.remainingAfter) ? visit.remainingAfter : null };
}

function coverage(usable: number, total: number, incomplete = 0): StatsCoverage {
    const excluded = total - usable;
    return { quality: !usable ? 'unavailable' : excluded || incomplete ? 'partial' : 'complete', usable, excluded };
}

function average(samples: Sample[], total: number): AverageStat {
    const darts = samples.reduce((count, sample) => count + sample.darts, 0);
    const points = samples.reduce((count, sample) => count + sample.points, 0);
    return { value: darts ? points * 3 / darts : null, darts, coverage: coverage(samples.length, total) };
}

const reachableStarts = new Map<number, boolean>();
function hasFinish(start: number): boolean {
    if (start > 170) return false;
    const cached = reachableStarts.get(start);
    if (cached !== undefined) return cached;
    const reachable = isCheckoutReachable(start);
    reachableStarts.set(start, reachable);
    return reachable;
}

function checkoutStats(visits: InterpretedVisit[]): CheckoutStats {
    const opportunities: { start: number; checkout: boolean }[] = [];
    let usable = 0;
    for (const visit of visits) {
        if (visit.start === null || visit.outcome === null) continue;
        const reachable = hasFinish(visit.start);
        if (!reachable && visit.outcome === 'checkout') continue;
        usable++;
        if (reachable) opportunities.push({ start: visit.start, checkout: visit.outcome === 'checkout' });
    }
    const conversion = (min: number, max: number): Conversion => {
        const eligible = opportunities.filter(item => item.start >= min && item.start <= max);
        const successes = eligible.filter(item => item.checkout).length;
        return { successes, opportunities: eligible.length, pct: eligible.length ? successes * 100 / eligible.length : null };
    };
    return {
        overall: conversion(2, 170), from40to80: conversion(40, 80),
        from81to120: conversion(81, 120), from121to170: conversion(121, 170),
        coverage: coverage(usable, visits.length),
    };
}

function summarizeVisits(visits: InterpretedVisit[]): VisitStats {
    const knownCounts = visits.flatMap(visit => visit.scores ? [visit.scores.length] : []);
    const outcomes = visits.flatMap(visit => visit.outcome ? [visit.outcome] : []);
    const points = visits.flatMap(visit => visit.credited === null ? [] : [visit.credited]);
    return {
        visits: visits.length,
        average: average(visits.flatMap(visit => visit.sample ? [visit.sample] : []), visits.length),
        recordedDarts: { count: knownCounts.length ? sum(knownCounts) : null, coverage: coverage(knownCounts.length, visits.length) },
        checkouts: checkoutStats(visits),
        outcomes: {
            checkouts: outcomes.filter(item => item === 'checkout').length,
            busts: outcomes.filter(item => item === 'bust').length,
            coverage: coverage(outcomes.length, visits.length),
        },
        scoringVisits: {
            count100Plus: points.filter(score => score >= 100).length,
            count140Plus: points.filter(score => score >= 140).length,
            count180s: points.filter(score => score === 180).length,
            coverage: coverage(points.length, visits.length),
        },
    };
}

function playerVisits(leg: Leg, playerId: string): InterpretedVisit[] {
    return leg.visits.filter(visit => visit.playerId === playerId).map(interpretVisit);
}

export function getPlayerLegStats(leg: Leg, playerId: string): VisitStats {
    return summarizeVisits(playerVisits(leg, playerId));
}

export function getPlayerMatchStats(match: Match, playerId: string): VisitStats {
    return summarizeVisits(match.legs.flatMap(leg => playerVisits(leg, playerId)));
}

function doubleLandings(visits: InterpretedVisit[]): DoubleLandings {
    let usable = 0;
    let incompleteVisits = 0;
    const counts = new Map<number, number>();
    for (const visit of visits) {
        const observed = visit.landings.flatMap(landing => landing ? [landing] : []);
        if (observed.length === 0) continue;
        usable++;
        if (observed.length < visit.landings.length) incompleteVisits++;
        for (const landing of observed) {
            if (landing.multiplier === 2) counts.set(landing.segment, (counts.get(landing.segment) ?? 0) + 1);
        }
    }
    return {
        bySegment: Array.from(counts, ([segment, count]) => ({ segment, count }))
            .filter(item => item.segment !== 25).sort((a, b) => b.count - a.count || a.segment - b.segment),
        innerBull: usable ? counts.get(25) ?? 0 : null,
        coverage: coverage(usable, visits.length, incompleteVisits),
        incompleteVisits,
    };
}

function firstNine(visits: InterpretedVisit[]): Sample | null {
    let darts = 0;
    let points = 0;
    for (const visit of visits) {
        const sample = firstNineVisitSample(visit, 9 - darts);
        if (!sample) return null;
        points += sample.points;
        darts += sample.darts;
        if (darts === 9) break;
    }
    return { darts, points };
}

function firstNineVisitSample(visit: InterpretedVisit, remaining: number): Sample | null {
    if (visit.scores && visit.sample) {
        if (visit.scores.length <= remaining) return visit.sample;
        return { darts: remaining, points: visit.outcome === 'bust' ? 0 : sum(visit.scores.slice(0, remaining)) };
    }
    // A missing observation beyond the cutoff does not erase a reliable prefix.
    const raw = visit.rawScores;
    if (!Array.isArray(raw) || raw.length <= remaining || raw.length > 3 || visit.credited === null || !visit.outcome) return null;
    const scores = [...raw];
    if (!scores.slice(remaining).some(score => score == null)) return null;
    const prefix = getRecordedScores(scores.slice(0, remaining));
    const observed = getRecordedScores(scores.filter(score => score != null));
    if (!prefix || !observed || (visit.outcome !== 'bust' && sum(observed) > visit.credited)) return null;
    return { darts: remaining, points: visit.outcome === 'bust' ? 0 : sum(prefix) };
}

function bestLegCandidate(match: Match, leg: Leg, visits: InterpretedVisit[]): BestLegStat | null {
    const samples = visits.flatMap(visit => visit.sample ? [visit.sample] : []);
    if (samples.length !== visits.length || !isRemaining(match.startScore) || match.startScore < 2) return null;
    const stat = average(samples, visits.length);
    if (stat.value === null) return null;
    return { legId: leg.id, matchId: match.id, startScore: match.startScore, dartsThrown: stat.darts, avg3Dart: stat.value };
}

function rankBestLeg(a: BestLegStat, b: BestLegStat): number {
    const byId = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    return a.dartsThrown - b.dartsThrown || b.avg3Dart - a.avg3Dart
        || byId(a.matchId, b.matchId) || byId(a.legId, b.legId);
}

function isCompletedMatch(match: Match): boolean {
    return match.status === 'COMPLETED';
}

export function getMatchWinnerId(match: Match): string | undefined {
    if (!isCompletedMatch(match) || !match.legs.length) return undefined;
    if (match.legWinsByPlayer) {
        let bestId: string | undefined;
        let bestWins = -1;
        for (const [pid, wins] of Object.entries(match.legWinsByPlayer)) {
            if (wins > bestWins) {
                bestWins = wins;
                bestId = pid;
            }
        }
        return bestId;
    }
    return match.legs[match.legs.length - 1].winnerPlayerId;
}

export function aggregatePlayerStats(matches: Match[], players: Player[], playerId: string): PlayerAggregatedStats {
    const relevant = matches.filter(match => isCompletedMatch(match) && match.playerIds.includes(playerId));
    const legs = relevant.flatMap(match => match.legs.map(leg => ({ match, leg, visits: playerVisits(leg, playerId) })))
        .filter(item => item.visits.length > 0);
    const visits = legs.flatMap(item => item.visits);
    const won = legs.filter(({ leg }) => leg.winnerPlayerId === playerId);
    const started = legs.filter(({ leg }) => leg.startingPlayerId === playerId);
    const startedWon = won.filter(({ leg }) => leg.startingPlayerId === playerId).length;
    const notStarted = legs.length - started.length;
    const notStartedWon = won.length - startedWon;
    const ranked = won.flatMap(({ match, leg, visits }) => {
        const candidate = bestLegCandidate(match, leg, visits);
        return candidate ? [candidate] : [];
    }).sort(rankBestLeg);

    return {
        ...summarizeVisits(visits), playerId, playerName: players.find(player => player.id === playerId)?.name,
        matchesPlayed: relevant.length, legsPlayed: legs.length, legsWon: won.length,
        first9: average(legs.flatMap(({ visits }) => {
            const sample = firstNine(visits);
            return sample ? [sample] : [];
        }), legs.length),
        legWinByStarting: {
            legsStarted: started.length, legsStartedWon: startedWon,
            startedPct: started.length ? startedWon * 100 / started.length : null,
            legsNotStarted: notStarted, legsNotStartedWon: notStartedWon,
            notStartedPct: notStarted ? notStartedWon * 100 / notStarted : null,
        },
        doubles: doubleLandings(visits),
        bestLeg: ranked[0],
        bestLegCoverage: coverage(ranked.length, won.length + legs.filter(({ leg }) => !leg.winnerPlayerId).length),
    };
}

export type PlayerStatsByWindow = Record<StatsWindowKey, PlayerAggregatedStats>;

export function getPlayerStatsByWindow(matches: Match[], players: Player[], playerId: string): PlayerStatsByWindow {
    const relevant = matches.filter(match => isCompletedMatch(match) && match.playerIds.includes(playerId));
    const latest = [...relevant].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    const now = Date.now();
    const since = (days: number) => relevant.filter(match => Date.parse(match.createdAt) >= now - days * 86_400_000);
    return {
        lastSession: aggregatePlayerStats(latest ? [latest] : [], players, playerId),
        last7d: aggregatePlayerStats(since(7), players, playerId),
        last30d: aggregatePlayerStats(since(30), players, playerId),
        allTime: aggregatePlayerStats(relevant, players, playerId),
    };
}

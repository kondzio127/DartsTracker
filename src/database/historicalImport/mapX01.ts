import { completeX01LegIfNeeded } from '../../application/x01Operations';
import { applyDart, commitTurn, createDartThrow, createInitialLegState, type DartThrow, type X01LegState } from '../../engine/x01';
import type { DartMultiplier, Leg, Match, Visit } from '../../types/domain';
import type { CompatibilityRecord } from '../repositories/historicalMembership';
import { generatedIdentity, type CreateSha256 } from './sourceCapture';
import { bindingFits, row, sameData, type HistoricalMapping, type RecordView } from './mappingEvidence';
import type { SourceNode } from './sourceIndex';

const matchFields = ['id', 'mode', 'startScore', 'bestOfLegs', 'bestOfSets', 'createdAt', 'finishedAt', 'abandonedAt', 'status',
    'visitCompletionPolicy', 'playerIds', 'legs', 'legWinsByPlayer'] as const;
const workspaceFields = ['startScore', 'playerOrder', 'scoresByPlayer', 'currentPlayerId', 'winnerPlayerId', 'visits',
    'turnStartRemaining', 'turnStatus', 'turnDarts'] as const;
type Aggregate = Extract<CompatibilityRecord, { kind: 'x01-aggregate' }>['visits'][number];
type VisitEvidence = ReturnType<typeof inspectVisit>;
type LegEvidence = { node: SourceNode; id?: string; sequence?: number; start?: string; winner?: string; visits: VisitEvidence[]; valid: boolean };

function last<T>(items: readonly T[]): T | undefined { return items[items.length - 1]; }

function boardDart(score: number | undefined, segment: number | undefined, multiplier: number | undefined): DartThrow | undefined {
    if (segment === undefined || multiplier === undefined || score === undefined ||
        (segment === 0 ? multiplier !== 1 : segment === 25 ? multiplier > 2 : segment < 1 || segment > 20) ||
        multiplier < 1 || multiplier > 3) return;
    const dart = createDartThrow(segment, multiplier as DartMultiplier);
    if (dart.score === score) return dart;
}

function inspectVisit(map: HistoricalMapping, node: SourceNode, legId: string | undefined, modern: boolean) {
    map.replay(node);
    const view = map.object(node, ['id', 'legId', 'playerId', 'createdAt', 'scores', 'segments', 'multipliers',
        'totalScore', 'remainingBefore', 'remainingAfter', 'isBust', 'isCheckout'], true);
    const id = view.text('id'), leg = view.text('legId'), player = view.text('playerId'), createdAt = view.time('createdAt');
    const total = view.number('totalScore', 0, 180), before = view.number('remainingBefore', 1, Number.MAX_SAFE_INTEGER, true);
    const after = view.number('remainingAfter');
    const bust = view.boolean('isBust'), checkout = view.boolean('isCheckout');
    const scores = view.array('scores'), segments = view.array('segments', true), multipliers = view.array('multipliers', true);
    const count = scores?.length ?? 0;
    const padding = count === 3 && before === undefined && !view.has('segments') && !view.has('multipliers') &&
        map.index.integer(scores![1]) === 0 && map.index.integer(scores![2]) === 0;
    const darts: { position: number; dart: DartThrow }[] = [];
    const scored: { position: number; score: number }[] = [];
    const detailed = segments !== undefined && multipliers !== undefined;
    if (scores && count > 0 && count <= 3 && !padding) {
        for (let index = 0; index < count; index++) {
            const score = map.index.integer(scores[index]);
            if (score !== undefined && score >= 0 && score <= 60 &&
                (score <= 20 || score === 25 || score === 50 || (score % 2 === 0 && score <= 40) || score % 3 === 0)) {
                scored.push({ position: index + 1, score });
                const dart = boardDart(score, segments?.[index] && map.index.integer(segments[index]),
                    multipliers?.[index] && map.index.integer(multipliers[index]));
                if (dart) darts.push({ position: index + 1, dart });
            }
        }
    }
    const observedDarts = !padding && count > 0 && scored.length === count ? count : undefined;
    const attempted = observedDarts === undefined ? undefined : scored.reduce((sum, entry) => sum + entry.score, 0);
    const fullDetails = detailed && segments.length === count && multipliers.length === count && count > 0 && darts.length === count;
    const contradictorySlots = view.has('segments') || view.has('multipliers') ? !fullDetails : false;
    const contradictorySummary = (bust === true && checkout === true) ||
        (bust === false && attempted !== undefined && total !== undefined && total !== attempted) ||
        (before !== undefined && after !== undefined &&
            (bust === true ? before !== after : total !== undefined && before - after !== total)) ||
        (checkout === true && after !== undefined && after !== 0) || (checkout === false && after === 0);
    const valid = view.valid && id !== undefined && player !== undefined && leg === legId && legId !== undefined &&
        before !== undefined && after !== undefined && total !== undefined && createdAt !== undefined && bust !== undefined &&
        checkout !== undefined && !contradictorySummary && !contradictorySlots && (fullDetails ||
            (!modern && observedDarts !== undefined && !checkout && !bust && after > 1));
    const parentMatches = leg !== undefined && leg === legId;
    const eligible = parentMatches && !contradictorySummary && !contradictorySlots &&
        (before !== undefined || !view.has('remainingBefore'));
    const totalNode = view.get('totalScore');
    const totalToken = totalNode?.kind === 'number' ? map.index.token(totalNode) : '';
    const oldFraction = padding && totalToken.length <= 32 ? Number(totalToken) : undefined;
    const exactTotal = total ?? (oldFraction !== undefined && oldFraction > 0 && oldFraction <= 180 &&
        String(oldFraction) === totalToken ? oldFraction : undefined);
    const allPoints = !padding || (exactTotal !== undefined && (map.index.integer(scores![0]) === exactTotal ||
        map.index.token(scores![0]) === totalToken)) ? exactTotal : undefined;
    if (padding) map.decision(node, 'scores', view.get('scores'), 'compatibility', 'aggregate');
    const aggregate: Aggregate = {
        source: map.origin(node),
        ...(eligible && bust === true && ((allPoints ?? 0) > 0 || attempted !== undefined)
            ? { attemptedTotal: (allPoints ?? 0) > 0 ? allPoints : attempted } : {}),
        ...(eligible && observedDarts !== undefined ? { observedDarts } : {}),
        ...(darts.length ? { landings: darts.map(({ position, dart }) => ({ position, ...dart })) } : {}),
    };
    return { node, id, player, createdAt, total, before, after, bust, checkout, darts, scored, fullDetails, valid,
        aggregate, eligible, allPoints };
}

function rotated(roster: string[], start: string) {
    const index = roster.indexOf(start);
    return [...roster.slice(index), ...roster.slice(0, index)];
}

function replayLeg(map: HistoricalMapping, leg: LegEvidence, roster: string[], startScore: number, edited: boolean) {
    if (!leg.valid || !leg.start || !roster.includes(leg.start)) return;
    let state = createInitialLegState(rotated(roster, leg.start), startScore);
    const visits: Visit[] = [];
    const ids = map.identityCounts(leg.visits.map(visit => visit.node));
    for (const evidence of leg.visits) {
        const { id, player, before, after, total, bust, checkout, createdAt, darts, scored, fullDetails, valid } = evidence;
        if (!valid || !id || ids.get(id) !== 1 || state.winnerPlayerId || player !== state.currentPlayerId ||
            before !== state.turnStartRemaining || (edited && !fullDetails)) return;
        if (fullDetails) {
            for (const { dart } of darts) {
                const next = applyDart(state, dart);
                if (next === state) return;
                state = next;
            }
            const result = commitTurn(state, { id, createdAt: createdAt! });
            const visit = result.committedVisit;
            if (!visit || visit.totalScore !== total || visit.remainingAfter !== after || visit.isBust !== bust ||
                visit.isCheckout !== checkout) return;
            visits.push({ ...visit, legId: leg.id! });
            state = { ...result.legState, visits: [] };
        } else {
            const playerIndex = state.playerOrder.indexOf(player);
            const next = state.playerOrder[(playerIndex + 1) % roster.length];
            const remaining = { ...state.scoresByPlayer, [player]: after! };
            visits.push({ id, legId: leg.id!, playerId: player, scores: scored.map(d => d.score), totalScore: total!,
                remainingBefore: before!, remainingAfter: after!, isBust: false, isCheckout: false, createdAt: createdAt! });
            state = { ...state, currentPlayerId: next, scoresByPlayer: remaining, turnStartRemaining: remaining[next] };
        }
    }
    if (state.winnerPlayerId === leg.winner) return { ...state, visits };
}

/** Compatibility replay only credits corroborated chronological aggregate facts. */
function projectLeg(leg: LegEvidence, roster: string[] | undefined, startScore: number | undefined) {
    let start = startScore !== undefined && roster?.includes(leg.start ?? '') ? createInitialLegState(rotated(roster, leg.start!), startScore) : undefined;
    return leg.visits.map((visit, index) => {
        const fact = { ...visit.aggregate };
        if (start && visit.eligible && start.currentPlayerId === visit.player && visit.after !== undefined &&
            (visit.before === undefined || visit.before === start.turnStartRemaining)) {
            const remaining = start.turnStartRemaining;
            let result = start;
            if (visit.fullDetails) for (const { dart } of visit.darts) result = applyDart(result, dart);
            const attempted = fact.attemptedTotal;
            let prefixRemaining = remaining;
            // Aggregate totals have no dart prefix. Individual scores can prove termination without rings.
            const reachable = fact.observedDarts === undefined || visit.scored.slice(0, -1).every(({ score }) => {
                prefixRemaining -= score;
                return prefixRemaining > 1;
            });
            const bustProven = visit.fullDetails ? result.turnStatus === 'BUST' && result.turnDarts.length === visit.darts.length
                : attempted !== undefined && (remaining - attempted < 0 || remaining - attempted === 1 ||
                    (remaining === attempted && visit.total === 0));
            if (reachable && visit.bust === true && visit.checkout === false && visit.after === remaining &&
                bustProven) {
                fact.total = 0;
            } else if (reachable && visit.bust === false && visit.allPoints !== undefined && remaining - visit.allPoints === visit.after &&
                ((visit.checkout === false && visit.after > 1) ||
                    (visit.checkout === true && visit.after === 0 && index === leg.visits.length - 1 && visit.player === leg.winner))) {
                if (visit.fullDetails && (result.turnDarts.length !== visit.darts.length ||
                    result.turnStatus !== (visit.checkout ? 'CHECKOUT' : 'IN_PROGRESS'))) {
                    start = undefined;
                } else {
                    fact.total = visit.allPoints;
                    if (visit.checkout) fact.checkout = visit.fullDetails ? 'verified-double-out' : 'legacy-reported';
                }
            } else {
                start = undefined;
            }
            if (start) {
                const order = start.playerOrder;
                const next = order[(order.indexOf(start.currentPlayerId) + 1) % order.length];
                const scores: Record<string, number> = { ...start.scoresByPlayer, [start.currentPlayerId]: visit.after };
                start = { ...start, currentPlayerId: next, scoresByPlayer: scores, turnStartRemaining: scores[next] };
            }
        } else {
            start = undefined;
        }
        return { ...fact, eligibility: { creditedScore: fact.total !== undefined, dartCount: fact.observedDarts !== undefined,
            landings: !!fact.landings?.length, legacyCheckout: fact.checkout === 'legacy-reported',
            doubleOut: fact.checkout === 'verified-double-out' } };
    });
}

function scoreMap(map: HistoricalMapping, node: SourceNode | undefined, roster: string[]) {
    if (!node) return;
    const view = map.keyed(node, true);
    if (view.keys().length !== roster.length) return;
    const values: [string, number][] = [];
    for (const id of roster) {
        const value = view.number(id);
        if (value === undefined) return;
        values.push([id, value]);
    }
    if (view.valid) return Object.fromEntries(values);
}

function inspectMatch(map: HistoricalMapping, node: SourceNode, active: boolean) {
    const view = map.object(node, matchFields, true);
    const id = view.text('id'), mode = view.text('mode'), start = view.number('startScore', 1);
    const best = view.number('bestOfLegs', 1, Number.MAX_SAFE_INTEGER, true), sets = view.number('bestOfSets', 1, Number.MAX_SAFE_INTEGER, true);
    const created = view.time('createdAt'), finished = view.time('finishedAt', true), abandoned = view.time('abandonedAt', true);
    const explicit = view.text('status', true), policy = view.text('visitCompletionPolicy', true);
    const rosterEntries = view.array('playerIds'), roster = map.roster(rosterEntries, 4);
    const rawRoster = rosterEntries?.map(entry => map.index.string(entry));
    const legNodes = view.array('legs') ?? [];
    const winsNode = view.use('legWinsByPlayer', 'object', true);
    const legs: LegEvidence[] = legNodes.map(node => {
        const leg = map.object(node, ['id', 'matchId', 'sequence', 'startingPlayerId', 'winnerPlayerId', 'visits'], true);
        const legId = leg.text('id'), parent = leg.text('matchId'), sequence = leg.number('sequence', 1);
        const starter = leg.text('startingPlayerId'), winner = leg.text('winnerPlayerId', true);
        const visits = (leg.array('visits') ?? []).map(node => inspectVisit(map, node, legId, false));
        return { node, id: legId, sequence, start: starter, winner, visits,
            valid: leg.valid && legId !== undefined && parent === id && sequence !== undefined && !!starter && !!winner };
    });
    const rawLegs = legs.map(leg => ({
        id: leg.id, seq: leg.sequence, start: leg.start, winner: leg.winner,
        visits: leg.visits.map(({ id, player, createdAt, total, before, after, bust, checkout, darts, scored }) =>
            ({ id, player, createdAt, total, before, after, bust, checkout, darts, scored })),
    }));
    const status = explicit ?? (finished ? 'COMPLETED' : active ? 'IN_PROGRESS' : 'ABANDONED');
    if (!view.has('status')) map.decision(node, 'status', undefined, 'derived', 'lifecycle');
    if (!view.has('bestOfLegs')) map.decision(node, 'bestOfLegs', undefined, 'derived', 'default');
    if (!view.has('visitCompletionPolicy')) map.decision(node, 'visitCompletionPolicy', undefined, 'derived', 'default');
    const wins = roster && scoreMap(map, winsNode, roster);
    const winning = roster && Object.fromEntries(roster.map(player => [player, 0]));
    const distinct = map.identityCounts(legNodes);
    const replays: X01LegState[] = [];
    if (roster && start !== undefined) for (const [index, leg] of legs.entries()) {
        if (!id || !leg.id || distinct.get(leg.id) !== 1 || leg.sequence !== index + 1 || leg.start !== roster[index % roster.length] ||
            !bindingFits(id, leg.id) || leg.visits.some(visit => visit.id !== undefined && !bindingFits(id, leg.id!, visit.id))) break;
        const replay = replayLeg(map, leg, roster, start, false);
        if (!replay || !leg.winner || !winning || winning[leg.winner] === undefined) break;
        if (replay.visits.some(visit => (created && Date.parse(visit.createdAt) < Date.parse(created)) ||
            (finished && Date.parse(visit.createdAt) > Date.parse(finished)) ||
            (abandoned && Date.parse(visit.createdAt) > Date.parse(abandoned)))) break;
        replays.push(replay);
        winning[leg.winner]++;
    }
    const threshold = Math.floor((best ?? 1) / 2) + 1;
    const leaders = winning ? Object.values(winning).filter(wins => wins >= threshold) : [];
    const valid = view.valid && id !== undefined && bindingFits(id) && mode === 'X01' && start !== undefined && roster !== undefined && created !== undefined &&
        (policy === undefined || policy === 'automatic' || policy === 'manual') && (!winsNode || !!wins && sameData(wins, winning)) &&
        (status === 'COMPLETED' ? !!finished && !abandoned && leaders.length === 1 && last(legs)?.winner !== undefined &&
            winning![last(legs)!.winner!] === threshold && (!created || Date.parse(finished) >= Date.parse(created)) :
            status === 'ABANDONED' ? !finished && leaders.length === 0 && (!abandoned || Date.parse(abandoned) >= Date.parse(created)) :
                status === 'IN_PROGRESS' && !finished && !abandoned && leaders.length === 0) && replays.length === legs.length;
    return { node, id, start, best, sets, created, finished, abandoned, status, policy, roster, wins, legs, replays, winning, valid,
        comparison: { id, mode, start, best, sets, created, finished, abandoned, status, policy, rawRoster, rawLegs, wins } };
}

type MatchEvidence = ReturnType<typeof inspectMatch>;
function emitLeg(map: HistoricalMapping, matchId: string, leg: LegEvidence, visitState: X01LegState) {
    map.item(leg.node, 'x01-leg', 'normalized');
    map.bind(leg.node, 'x01_legs', [matchId, leg.id!]);
    map.result.gameplay.push([row('x01_legs', matchId, leg.id!, leg.sequence!, leg.start!, leg.winner ?? null)]);
    for (const [index, visit] of visitState.visits.entries()) {
        const evidence = leg.visits[index];
        map.item(evidence.node, 'x01-visit', 'normalized');
        map.bind(evidence.node, 'x01_visits', [matchId, leg.id!, visit.id]);
        map.result.gameplay.push([
            row('x01_visits', matchId, leg.id!, visit.id, index + 1, visit.playerId, visit.totalScore, visit.remainingBefore,
                visit.remainingAfter, Number(visit.isBust), Number(visit.isCheckout), evidence.scored.length, visit.createdAt),
            ...evidence.scored.map(({ position, score }) => {
                const dart = evidence.darts.find(entry => entry.position === position)?.dart;
                return row('x01_visit_darts', matchId, leg.id!, visit.id, position, score, dart?.segment ?? null,
                    dart?.multiplier ?? null, null, null);
            }),
        ]);
    }
}

function emitMatch(map: HistoricalMapping, match: MatchEvidence) {
    const { node, id, start, best, sets, status, created, finished, abandoned, policy, roster } = match;
    map.item(node, 'x01-match', 'normalized');
    map.bind(node, 'x01_matches', [id!]);
    map.result.gameplay.push([
        row('x01_matches', id!, start!, best ?? null, sets ?? null, status, created!, finished ?? null, abandoned ?? null, policy ?? null),
        ...roster!.map((player, index) => row('x01_match_players', id!, player, index)),
    ]);
    match.legs.forEach((leg, index) => emitLeg(map, id!, leg, match.replays[index]));
}

function compatibility(map: HistoricalMapping, match: MatchEvidence) {
    map.item(match.node, 'x01-match', 'compatibility');
    const visits = match.legs.flatMap(leg => {
        map.item(leg.node, 'x01-leg', 'compatibility');
        for (const visit of leg.visits) map.item(visit.node, 'x01-visit', 'compatibility');
        return projectLeg(leg, match.roster, match.start);
    });
    projectVisits(map, match.node, visits);
}

function projectVisits(map: HistoricalMapping, owner: SourceNode, visits: Aggregate[]) {
    const eligible = visits.filter(visit => visit.total !== undefined || visit.attemptedTotal !== undefined ||
        visit.checkout || visit.landings?.length || visit.observedDarts !== undefined);
    map.result.compatibility.set(owner.id, {
        kind: 'x01-aggregate', origin: map.origin(owner), visits,
        coverage: { source: visits.length, classified: eligible.length, excluded: visits.length - eligible.length },
    });
}

async function restoreWorkspace(map: HistoricalMapping, state: RecordView, match: MatchEvidence, node: SourceNode, idNode: SourceNode,
    createSha256: CreateSha256) {
    if (!match.valid || match.status !== 'IN_PROGRESS' || match.sets !== undefined) return;
    const roster = match.roster!;
    const view = map.object(node, workspaceFields, true);
    const id = state.text('currentLegId'), current = view.text('currentPlayerId');
    const winner = view.text('winnerPlayerId', true), start = view.number('startScore', 1);
    const turnStart = view.number('turnStartRemaining', 1), status = view.text('turnStatus');
    const order = map.roster(view.array('playerOrder'), roster.length);
    const scores = scoreMap(map, view.use('scoresByPlayer', 'object'), roster);
    const wins = scoreMap(map, state.use('currentLegWins', 'object'), roster);
    const archived = match.legs.find(leg => leg.id === id);
    const sequence = archived?.sequence ?? match.legs.length + 1;
    const startPlayer = roster[(sequence - 1) % roster.length];
    const visits = (view.array('visits') ?? []).map(node => inspectVisit(map, node, id, true));
    const drafts = view.array('turnDarts') ?? [];
    for (const visit of visits) map.item(visit.node, 'x01-visit', 'compatibility');
    const leg: LegEvidence = { node, id, sequence, start: startPlayer, winner, visits, valid: true };
    if (visits.length) projectVisits(map, node, projectLeg(leg, roster, start));
    const draft = drafts.length > 3 ? [] : drafts.map(node => {
        const dart = map.object(node, ['score', 'segment', 'multiplier'], true);
        const result = boardDart(dart.number('score', 0, 60), dart.number('segment', 0, 25), dart.number('multiplier', 1, 3));
        return dart.valid ? result : undefined;
    });
    if (!view.valid || !id || !bindingFits(match.id!, id) ||
        visits.some(visit => visit.id !== undefined && !bindingFits(match.id!, id, visit.id)) ||
        start !== match.start || !sameData(order, rotated(roster, startPlayer)) ||
        !scores || !wins || !sameData(wins, match.winning) || drafts.length > 3 || draft.some(d => !d) ||
        (archived && (!winner || archived !== last(match.legs)))) return;
    let replay = replayLeg(map, leg, roster, start!, true);
    if (!replay || replay.currentPlayerId !== current || replay.turnStartRemaining !== turnStart ||
        replay.visits.some(visit => Date.parse(visit.createdAt) < Date.parse(match.created!))) return;
    if (winner) {
        const terminalVisit = last(replay.visits);
        if (draft.length || status !== 'IN_PROGRESS' || !sameData(scores, replay.scoresByPlayer) ||
            !terminalVisit?.isCheckout || (archived && (archived.winner !== winner ||
                !sameData(last(match.replays)?.visits, replay.visits)))) return;
        const domainLegs: Leg[] = match.legs.map((leg, index) => ({ id: leg.id!, matchId: match.id!, sequence: leg.sequence!,
            startingPlayerId: leg.start!, winnerPlayerId: leg.winner, visits: match.replays[index].visits }));
        const domainMatch: Match = { id: match.id!, mode: 'X01', startScore: start!, playerIds: roster, legs: domainLegs,
            status: 'IN_PROGRESS', createdAt: match.created!, bestOfLegs: match.best };
        const newId = await generatedIdentity('x01-recovered-leg', map.archiveId, idNode.id, createSha256);
        const fixed = completeX01LegIfNeeded({ matches: [], currentMatch: domainMatch, currentLegState: replay,
            currentLegId: id, currentLegWins: wins }, { visitId: terminalVisit.id, nextLegId: newId, now: terminalVisit.createdAt });
        if (fixed.matchFinished || !fixed.state.currentLegState || !bindingFits(match.id!, newId) ||
            newId === id || match.legs.some(leg => leg.id === newId)) return;
        return { leg, replay, open: fixed.state.currentLegState, openId: newId, openSequence: fixed.state.currentMatch!.legs.length + 1, archived };
    }
    for (const dart of draft as DartThrow[]) {
        const next = applyDart(replay, dart);
        if (next === replay) return;
        replay = next;
    }
    if (!sameData(scores, replay.scoresByPlayer) || replay.turnStatus !== status ||
        (match.policy !== 'manual' && (draft.length >= 3 || status !== 'IN_PROGRESS'))) return;
    return { leg, replay, open: replay, openId: id, openSequence: sequence, archived };
}

export async function mapX01(map: HistoricalMapping, state: RecordView, createSha256: CreateSha256) {
    const historyNodes = state.array('matches', true) ?? [];
    const history = historyNodes.map(node => inspectMatch(map, node, false));
    const activeNode = state.use('currentMatch', 'object', true);
    const activeLeg = state.use('currentLegState', 'object', true);
    const idNode = state.use('currentLegId', 'string', true);
    const hasWorkspace = state.has('currentMatch') || state.has('currentLegState') || state.has('currentLegId');
    const active = activeNode && inspectMatch(map, activeNode, true);
    const ids = map.identityCounts(historyNodes);
    const occurrences = active?.id === undefined ? undefined : ids.get(active.id) ?? 0;
    const canonical = occurrences === 1 ? history.find(match => match.id === active?.id) : undefined;
    if (canonical && active && !map.index.entries(canonical.node).some(node => node.name === 'status') && canonical.status === 'ABANDONED') {
        canonical.status = 'IN_PROGRESS';
        canonical.comparison.status = 'IN_PROGRESS';
    }
    const equivalent = !!active?.valid && !!canonical?.valid && sameData(active.comparison, canonical.comparison);
    const recovery = active && activeLeg && idNode && (equivalent || occurrences === 0)
        ? await restoreWorkspace(map, state, active, activeLeg, idNode, createSha256) : undefined;
    if (hasWorkspace && !recovery) {
        const anchor = activeLeg ?? idNode ?? state.node;
        map.item(anchor, 'x01-workspace', 'blocker');
        map.block('x01-editable-state-unresolved', anchor);
    }
    for (const match of history) {
        const canNormalize = match.valid && ids.get(match.id!) === 1 && (match.status !== 'IN_PROGRESS' || (!!recovery && match === canonical));
        if (canNormalize) emitMatch(map, match);
        else compatibility(map, match);
    }
    if (!active || !activeNode) return;
    if (!recovery) {
        compatibility(map, active);
        return;
    }
    if (equivalent && canonical) {
        map.item(activeNode, 'x01-match', 'duplicate', canonical.node.id);
        map.decision(activeNode, 'alias', activeNode, 'duplicate', 'equivalent', 'value', canonical.node);
        for (const [index, leg] of active.legs.entries()) {
            const original = canonical.legs[index];
            map.item(leg.node, 'x01-leg', 'duplicate', original.node.id);
            map.decision(leg.node, 'alias', leg.node, 'duplicate', 'equivalent', 'value', original.node);
            for (const [position, visit] of leg.visits.entries()) {
                const source = original.visits[position].node;
                map.item(visit.node, 'x01-visit', 'duplicate', source.id);
                map.decision(visit.node, 'alias', visit.node, 'duplicate', 'equivalent', 'value', source);
            }
        }
    } else {
        emitMatch(map, active);
    }
    const { leg, replay, open, openId, openSequence } = recovery;
    map.result.compatibility.delete(leg.node.id);
    const matchId = active.id!;
    const workspaceNode = idNode!;
    map.item(workspaceNode, 'x01-workspace', 'normalized');
    map.bind(workspaceNode, 'x01_workspace', [1]);
    if (recovery.archived) {
        const original = last((canonical ?? active).legs)!;
        map.item(leg.node, 'x01-leg', 'duplicate', original.node.id);
        map.decision(leg.node, 'alias', leg.node, 'duplicate', 'equivalent', 'value', original.node);
        for (const [position, visit] of leg.visits.entries()) {
            const source = original.visits[position].node;
            map.item(visit.node, 'x01-visit', 'duplicate', source.id);
            map.decision(visit.node, 'alias', visit.node, 'duplicate', 'equivalent', 'value', source);
        }
    } else {
        emitLeg(map, matchId, leg, replay);
    }
    if (openId !== leg.id) {
        map.bind(workspaceNode, 'x01_legs', [matchId, openId], openId);
        map.decision(workspaceNode, 'workspaceIdentity', workspaceNode, 'derived', 'generated');
        map.result.gameplay.push([row('x01_legs', matchId, openId, openSequence, open.playerOrder[0], null)]);
    }
    map.result.gameplay.push([
        row('x01_workspace', 1, matchId, openId, open.currentPlayerId, open.turnStartRemaining, open.turnStatus, 0),
        ...Object.entries(open.scoresByPlayer).map(([id, remaining]) => row('x01_workspace_scores', 1, matchId, id, remaining)),
        ...open.turnDarts.map((dart, i) => row('x01_workspace_darts', 1, i + 1, dart.score, dart.segment, dart.multiplier, null, null)),
    ]);
}

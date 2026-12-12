import { advanceClassicTurn, buildClassicResults } from '../../application/classicOperations';
import { applyAroundTheClockDart, type AroundTheClockState } from '../../engine/aroundTheClock';
import type { AroundTheClockPlayerResult } from '../../types/domain';
import { playerState, undoLimit } from '../repositories/classicWorkspace';
import { generatedIdentity, type CreateSha256 } from './sourceCapture';
import { bindingFits, row, sameData, type HistoricalMapping, type RecordView } from './mappingEvidence';
import type { SourceNode } from './sourceIndex';

function hitMap(map: HistoricalMapping, node: SourceNode | undefined, maximum: number, completed: number) {
    if (!node) return;
    const view = map.keyed(node, true);
    const hits: [string, number][] = [];
    let hitCount = 0;
    for (const key of view.keys()) {
        const target = Number(key);
        const value = view.number(key, 0, 1);
        if (!Number.isSafeInteger(target) || String(target) !== key || target < 1 || target > maximum ||
            value !== Number(target <= completed)) return;
        hitCount += value;
        hits.push([key, value]);
    }
    if (view.valid && hitCount === completed) return Object.fromEntries(hits);
}

function inspectResult(map: HistoricalMapping, node: SourceNode, maximum: number): AroundTheClockPlayerResult | undefined {
    const view = map.object(node, ['playerId', 'completed', 'targetReached', 'dartsThrown', 'bestStreak', 'hitsByNumber'], true);
    const playerId = view.text('playerId'), completed = view.boolean('completed'), targetReached = view.number('targetReached', 0, maximum);
    const dartsThrown = view.number('dartsThrown'), bestStreak = view.number('bestStreak');
    const hits = view.use('hitsByNumber', 'object');
    if (!view.valid || playerId === undefined || completed === undefined || targetReached === undefined || dartsThrown === undefined ||
        bestStreak === undefined || completed !== (targetReached === maximum) || dartsThrown < targetReached ||
        !streakPossible(dartsThrown, targetReached, bestStreak)) return;
    const hitsByNumber = hitMap(map, hits, maximum, targetReached);
    if (hitsByNumber) return { playerId, completed, targetReached, dartsThrown, bestStreak, hitsByNumber };
}

function streakPossible(darts: number, hits: number, best: number, current?: number) {
    if (best > hits || hits > darts) return false;
    if (hits === 0) return current === undefined || current === 0;
    if (best === 0) return false;
    const misses = darts - hits;
    if (current === undefined) return Math.ceil(hits / best) - 1 <= misses;
    const earlierHits = hits - current;
    return current <= best && Math.ceil(earlierHits / best) <= misses &&
        (current === best || earlierHits >= best);
}

function inspectSession(map: HistoricalMapping, node: SourceNode) {
    const view = map.object(node, ['id', 'playerId', 'playerIds', 'winnerPlayerId', 'createdAt', 'finishedAt', 'maxTarget',
        'results', 'dartsThrown', 'bestStreak'], true);
    const id = view.text('id'), createdAt = view.time('createdAt'), finishedAt = view.time('finishedAt');
    const maximum = view.number('maxTarget', 1, Number.MAX_SAFE_INTEGER, true);
    const winner = view.text('winnerPlayerId', true), legacyWinner = view.text('playerId', true);
    const total = view.number('dartsThrown', 0, Number.MAX_SAFE_INTEGER, true);
    const best = view.number('bestStreak', 0, Number.MAX_SAFE_INTEGER, true);
    const roster = map.roster(view.array('playerIds', true), 4);
    const resultNodes = view.array('results', true) ?? [];
    const results = resultNodes.map(node => maximum === undefined ? undefined : inspectResult(map, node, maximum));
    const verifiedNodes = resultNodes.filter((_, i) => {
        const result = results[i];
        return !!result && result.playerId === roster?.[i] && result.completed === (result.playerId === winner);
    });
    const valid = view.valid && id !== undefined && bindingFits(id) && createdAt !== undefined && finishedAt !== undefined &&
        Date.parse(finishedAt) >= Date.parse(createdAt) && maximum !== undefined && winner !== undefined &&
        roster !== undefined && roster.includes(winner) && results.length === roster.length && verifiedNodes.length === roster.length &&
        !view.has('playerId') && !view.has('dartsThrown') && !view.has('bestStreak');
    if (view.get('dartsThrown')) map.decision(node, 'dartsThrown', view.get('dartsThrown'), 'compatibility', 'aggregate');
    if (view.get('bestStreak')) map.decision(node, 'bestStreak', view.get('bestStreak'), 'compatibility', 'aggregate');
    return { node, id, createdAt, finishedAt, maximum, winner, roster, valid, results: results as AroundTheClockPlayerResult[],
        projection: { kind: 'classic-aggregate' as const, origin: map.origin(node),
            verifiedResultNodes: verifiedNodes.map(node => map.origin(node)),
            ...(legacyWinner && map.result.players.has(legacyWinner) ? { reportedWinner: legacyWinner } : {}),
            ...(total !== undefined ? { sessionDarts: total } : {}),
            ...(best !== undefined && (total === undefined || best <= total) ? { sessionBestStreak: best } : {}),
            ...(maximum !== undefined ? { maximum } : {}),
            coverage: { source: resultNodes.length, classified: verifiedNodes.length,
                excluded: resultNodes.length - verifiedNodes.length } } };
}

function checkpoints(map: HistoricalMapping, node: SourceNode | undefined, roster: readonly string[], maximum?: number) {
    if (!node) return;
    const view = map.keyed(node, true);
    const states: [string, AroundTheClockState][] = [];
    if (view.keys().length !== roster.length) return;
    for (const id of roster) {
        const member = view.use(id, 'object');
        if (!member) return;
        const fields = map.object(member, ['maxTarget', 'currentTarget', 'dartsThrown', 'hitsByNumber', 'currentStreak', 'bestStreak', 'isFinished'], true);
        const maxTarget = fields.number('maxTarget', 1);
        const currentTarget = fields.number('currentTarget', 1, maxTarget);
        const dartsThrown = fields.number('dartsThrown');
        const currentStreak = fields.number('currentStreak');
        const bestStreak = fields.number('bestStreak');
        const isFinished = fields.boolean('isFinished');
        const hits = fields.use('hitsByNumber', 'object');
        if (!fields.valid || maxTarget === undefined || currentTarget === undefined || dartsThrown === undefined ||
            currentStreak === undefined || bestStreak === undefined || isFinished === undefined ||
            (maximum !== undefined && maximum !== maxTarget)) return;
        maximum = maxTarget;
        const completed = isFinished ? maxTarget : currentTarget - 1;
        const hitsByNumber = hitMap(map, hits, maxTarget, completed);
        if (!hitsByNumber || !streakPossible(dartsThrown, completed, bestStreak, currentStreak) ||
            (isFinished && currentStreak === 0)) return;
        const state = { maxTarget, currentTarget, dartsThrown, currentStreak, bestStreak, isFinished, hitsByNumber };
        try {
            states.push([id, playerState(JSON.stringify(state), maxTarget)]);
        } catch {
            return;
        }
    }
    if (view.valid) return Object.fromEntries(states);
}

function cursorMatches(roster: readonly string[], states: Record<string, AroundTheClockState>, index: number, slot: number, winner?: string) {
    const total = roster.reduce((sum, id) => sum + states[id].dartsThrown, 0) - Number(winner !== undefined);
    if (!Number.isSafeInteger(total) || total < 0) return false;
    const turns = Math.floor(total / 3);
    if (total % 3 !== slot || turns % roster.length !== index) return false;
    const full = Math.floor(turns / roster.length) * 3;
    return roster.every((id, position) => states[id].dartsThrown === full + (position < index ? 3 : position === index ? slot : 0) + Number(id === winner));
}

const workspaceNames = ['aroundTheClockPlayerIds', 'aroundTheClockStatesByPlayer', 'aroundTheClockCurrentPlayerIndex',
    'aroundTheClockDartInTurn', 'aroundTheClockStartedAt', 'aroundTheClockWinnerPlayerId', 'aroundTheClockUndoStack'] as const;

export async function mapClassic(map: HistoricalMapping, state: RecordView, createSha256: CreateSha256) {
    const sourceHistory = state.array('aroundTheClockSessions', true) ?? [];
    const history = sourceHistory.map(node => inspectSession(map, node));
    const ids = map.identityCounts(sourceHistory);
    map.result.classicHistory = sourceHistory.length;
    const rosterNode = state.get('aroundTheClockPlayerIds');
    const rosterEntries = state.array('aroundTheClockPlayerIds', true);
    const statesNode = state.use('aroundTheClockStatesByPlayer', 'object', true);
    const index = state.number('aroundTheClockCurrentPlayerIndex', 0, 3, true);
    const slot = state.number('aroundTheClockDartInTurn', 0, 2, true);
    const createdAt = state.time('aroundTheClockStartedAt', true);
    const winner = state.text('aroundTheClockWinnerPlayerId', true);
    const stack = state.array('aroundTheClockUndoStack', true) ?? [];
    for (const frame of stack) map.item(frame, 'classic-frame', 'compatibility');

    let winning: typeof history[number] | undefined;
    let workspace: { id: string; rows: ReturnType<typeof row>[] } | undefined;
    const possibleWorkspace = (rosterEntries?.length ?? 0) > 0 || (statesNode && map.index.entries(statesNode).length > 0) ||
        state.has('aroundTheClockStartedAt') || state.has('aroundTheClockWinnerPlayerId') || stack.length > 0 ||
        (index ?? 0) !== 0 || (slot ?? 0) !== 0 || workspaceNames.some(name => state.has(name) && (
            !state.get(name) || (name === 'aroundTheClockPlayerIds' && !rosterEntries) ||
            (name === 'aroundTheClockStatesByPlayer' && !statesNode) ||
            (name === 'aroundTheClockUndoStack' && state.get(name)?.kind !== 'array') ||
            (name === 'aroundTheClockCurrentPlayerIndex' && index === undefined) ||
            (name === 'aroundTheClockDartInTurn' && slot === undefined)));
    if (possibleWorkspace) {
        const anchor = rosterNode ?? statesNode ?? state.node;
        const roster = map.roster(rosterEntries, 4);
        const states = roster && checkpoints(map, statesNode, roster);
        const workspaceShape = !!roster && !!states && createdAt !== undefined && index !== undefined && index < roster.length &&
            slot !== undefined && (!state.has('aroundTheClockWinnerPlayerId') || winner !== undefined) &&
            (!state.has('aroundTheClockUndoStack') || state.get('aroundTheClockUndoStack')?.kind === 'array') &&
            cursorMatches(roster, states, index, slot, winner) &&
            sameData(roster.filter(id => states[id].isFinished), winner === undefined ? [] : [roster[index]]) &&
            (winner === undefined || winner === roster[index]);
        if (workspaceShape && rosterNode) {
            const maximum = states[roster[0]].maxTarget;
            let subsequent = states, followingIndex = index, followingSlot = slot;
            const playable: { node: SourceNode; actor: string; previous: AroundTheClockState; index: number; slot: number }[] = [];
            for (let i = stack.length - 1; i >= Math.max(0, stack.length - undoLimit); i--) {
                const node = stack[i];
                map.replay(node);
                const frame = map.object(node, ['statesByPlayer', 'currentPlayerIndex', 'dartInTurn', 'winnerPlayerId', 'sessionsLength'], true);
                const prior = checkpoints(map, frame.use('statesByPlayer', 'object'), roster, maximum);
                const actorIndex = frame.number('currentPlayerIndex', 0, roster.length - 1);
                const actorSlot = frame.number('dartInTurn', 0, 2);
                const count = frame.number('sessionsLength');
                const isWinning = i === stack.length - 1 && winner !== undefined;
                if (!frame.valid || frame.has('winnerPlayerId') || !prior || actorIndex === undefined || actorSlot === undefined ||
                    count !== history.length - Number(winner !== undefined) || !cursorMatches(roster, prior, actorIndex, actorSlot) ||
                    roster.some(id => prior[id].isFinished)) break;
                const actor = roster[actorIndex];
                const next = isWinning ? { playerIndex: actorIndex, dartSlot: actorSlot } : advanceClassicTurn(actorIndex, actorSlot, roster.length);
                if (next.playerIndex !== followingIndex || next.dartSlot !== followingSlot ||
                    roster.some(id => id !== actor && !sameData(prior[id], subsequent[id])) ||
                    prior[actor].dartsThrown === Number.MAX_SAFE_INTEGER ||
                    (!sameData(applyAroundTheClockDart(prior[actor], true), subsequent[actor]) &&
                        (isWinning || !sameData(applyAroundTheClockDart(prior[actor], false), subsequent[actor])))) break;
                if (isWinning) {
                    const result = history[count];
                    if (!result?.valid || ids.get(result.id!) !== 1 || result.winner !== actor || !sameData(result.roster, roster) ||
                        result.createdAt !== createdAt || result.maximum !== maximum ||
                        !sameData(result.results, buildClassicResults(roster, states))) break;
                    winning = result;
                }
                playable.push({ node, actor, previous: prior[actor], index: actorIndex, slot: actorSlot });
                subsequent = prior;
                followingIndex = actorIndex;
                followingSlot = actorSlot;
            }
            if (playable.length !== stack.length) map.block('classic-undo-suffix-incomplete', anchor);
            if (winner === undefined || winning) {
                const id = await generatedIdentity('classic-workspace', map.archiveId, rosterNode.id, createSha256);
                const baseline = Math.max(1, playable.length);
                map.result.playableFrames = playable.length;
                map.item(rosterNode, 'classic-workspace', 'normalized');
                map.bind(rosterNode, 'classic_workspace', [1], id);
                map.decision(rosterNode, 'workspaceIdentity', rosterNode, 'derived', 'generated');
                const rows = [
                    row('classic_workspace', 1, id, maximum, createdAt, index, slot, baseline, winning?.id ?? null),
                    ...roster.map((player, position) => row('classic_workspace_players', id, player, position, JSON.stringify(states[player]))),
                ];
                for (const [i, frame] of playable.reverse().entries()) {
                    const revision = baseline - playable.length + i + 1;
                    map.item(frame.node, 'classic-frame', 'normalized');
                    map.bind(frame.node, 'classic_undo', [id, revision]);
                    rows.push(row('classic_undo', id, revision, frame.actor, JSON.stringify(frame.previous), frame.index, frame.slot));
                }
                if (winning) rows.push(row('classic_winning_undo', id, baseline, winning.id!));
                workspace = { id, rows };
            }
        }
        if (!workspace) {
            map.item(anchor, 'classic-workspace', 'blocker');
            map.block('classic-editable-state-unresolved', anchor);
        }
    }

    for (const session of history) {
        const { node, id, createdAt, finishedAt, maximum, winner, results } = session;
        if (!session.valid || ids.get(id!) !== 1) {
            map.item(node, 'classic-session', 'compatibility');
            map.result.compatibility.set(node.id, session.projection);
            continue;
        }
        map.item(node, 'classic-session', 'normalized');
        map.bind(node, 'classic_sessions', [id!]);
        map.result.gameplay.push([
            row('classic_sessions', id!, session === winning ? workspace!.id : null, maximum!, createdAt!, finishedAt!, winner!, node.sibling + 1),
            ...results.map((result, index) => row('classic_results', id!, result.playerId, index, Number(result.completed), result.targetReached,
                result.dartsThrown, result.bestStreak, JSON.stringify(result.hitsByNumber))),
        ]);
    }
    if (workspace) {
        for (const operation of workspace.rows) map.result.gameplay.push([operation]);
    }
}

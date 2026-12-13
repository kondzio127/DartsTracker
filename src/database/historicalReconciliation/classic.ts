import { member } from './source';
import { list, type Ledger, type EvidenceNode, integer, idValue, fits, generated, origin, equal } from './evidence';
import { applyAroundTheClockDart, type AroundTheClockState } from '../../engine/aroundTheClock';

function runs(d: number, h: number, best: number, tail?: number) {
    if (d < h || best > h || (tail !== undefined && tail > best)) return false;
    if (!h) return best === 0 && !tail;
    if (!best) return false;
    // A miss splits hit runs. If the longest run is outside the trailing run it must fit there in full.
    return tail === undefined ? Math.ceil(h / best) <= d - h + 1 :
        Math.ceil((h - tail) / best) <= d - h && (tail === best || h - tail >= best);
}
function hits(ledger: Ledger, n: EvidenceNode | undefined, max: number, h: number) {
    if (!n?.members) return;
    const result: Record<string, number> = {};
    let sum = 0;
    for (const [key, entries] of n.members) {
        const target = Number(key);
        const count = ledger.value(entries[0]);
        if (entries.length !== 1) {
            for (const child of entries) ledger.observe(n, 'member', child, 'blocker', 5, 'contradictory');
            return;
        }
        const valid = integer(count, 0, 1);
        ledger.observe(n, 'member', entries[0], valid ? 'exact' : 'blocker', valid ? 1 : 4, valid ? undefined : 'malformed');
        if (!valid || String(target) !== key || !integer(target, 1, max) || count !== Number(target <= h)) return;
        result[key] = count;
        sum += count;
    }
    if (sum === h) return result;
}
function readState(ledger: Ledger, n: EvidenceNode, maximum?: number): AroundTheClockState | undefined {
    const max = ledger.get(n, 'maxTarget');
    const valid = ledger.fields(n, 'maxTarget:1 currentTarget:1-' + (integer(max, 1) ? max : Number.MAX_SAFE_INTEGER) +
        ' dartsThrown:0 bestStreak:0 currentStreak:0 isFinished:b hitsByNumber:o');
    const target = ledger.get(n, 'currentTarget');
    const d = ledger.get(n, 'dartsThrown');
    const b = ledger.get(n, 'bestStreak');
    const c = ledger.get(n, 'currentStreak');
    const f = ledger.get(n, 'isFinished');
    if (!valid || !integer(max, 1) || (maximum !== undefined && max !== maximum) || !integer(target, 1, max) ||
        !integer(d) || !integer(b) || !integer(c) || typeof f !== 'boolean') return;
    const h = f ? max : target - 1;
    const map = hits(ledger, member(n, 'hitsByNumber'), max, h);
    if (!map || !runs(d, h, b, c) || (f && (target !== max || c === 0))) return;
    return { maxTarget: max, currentTarget: target, isFinished: f, dartsThrown: d, bestStreak: b, currentStreak: c, hitsByNumber: map };
}
function checkpoint(ledger: Ledger, n: EvidenceNode | undefined, roster: string[], maximum?: number) {
    if (!n?.members || n.members.size !== roster.length) return;
    const states: AroundTheClockState[] = [];
    for (const id of roster) {
        const child = member(n, id);
        if (!child || child.kind !== 'object') return;
        ledger.observe(n, 'member', child);
        const state = readState(ledger, child, maximum ?? states[0]?.maxTarget);
        if (!state) return;
        states.push(state);
    }
    return states;
}
function cursor(states: AroundTheClockState[], index: number, slot: number, won: boolean) {
    const total = states.reduce((d, s) => d + s.dartsThrown, 0) - Number(won);
    if (!integer(total) || total % 3 !== slot || Math.floor(total / 3) % states.length !== index) return false;
    const rounds = Math.floor(total / (3 * states.length));
    return states.every((s, i) => s.dartsThrown === 3 * rounds + (i < index ? 3 : i === index ? slot + Number(won) : 0));
}
function historyResult(ledger: Ledger, n: EvidenceNode) {
    const valid = ledger.fields(n, 'id:s createdAt:date finishedAt:date maxTarget?:1 winnerPlayerId?:s playerId?:s dartsThrown?:0 bestStreak?:0 playerIds?:a results?:a');
    const id = ledger.get(n, 'id');
    const max = ledger.get(n, 'maxTarget');
    const winner = ledger.get(n, 'winnerPlayerId');
    const start = ledger.get(n, 'createdAt');
    const end = ledger.get(n, 'finishedAt');
    const roster = list(member(n, 'playerIds')).map(a => ledger.value(a));
    const children = list(member(n, 'results'));
    const results = children.map(child => {
        if (!integer(max, 1)) return;
        const valid = ledger.fields(child, 'playerId:s completed:b targetReached:0-' + max + ' dartsThrown:0 bestStreak:0 hitsByNumber:o');
        const player = ledger.get(child, 'playerId');
        const h = ledger.get(child, 'targetReached');
        const d = ledger.get(child, 'dartsThrown');
        const b = ledger.get(child, 'bestStreak');
        const f = ledger.get(child, 'completed');
        if (!valid || !idValue(player) || !integer(h, 0, max) || !integer(d) || !integer(b) || f !== (h === max) || !runs(d, h, b)) return;
        const map = hits(ledger, member(child, 'hitsByNumber'), max, h);
        if (map) return { playerId: player, completed: f, targetReached: h, dartsThrown: d, bestStreak: b, hitsByNumber: map };
    });
    const verified = children.filter((_, i) => results[i] && results[i]!.playerId === roster[i] && results[i]!.completed === (winner === roster[i]));
    const total = ledger.get(n, 'dartsThrown');
    const best = ledger.get(n, 'bestStreak');
    const legacy = ledger.get(n, 'playerId');
    for (const key of ['dartsThrown', 'bestStreak']) if (member(n, key)) ledger.observe(n, key, member(n, key), 'compatibility', 8);
    const complete = valid && idValue(id) && fits(id) && integer(max, 1) && ledger.roster(roster) && roster.includes(String(winner)) &&
        typeof start === 'string' && typeof end === 'string' && Date.parse(end) >= Date.parse(start) &&
        verified.length === roster.length && children.length === roster.length &&
        ['playerId', 'dartsThrown', 'bestStreak'].every(k => !n.members?.has(k));
    const projection = {
        kind: 'classic-aggregate', origin: origin(ledger.archive, n), verifiedResultNodes: verified.map(c => origin(ledger.archive, c)),
        ...(typeof legacy === 'string' && ledger.players.has(legacy) ? { reportedWinner: legacy } : {}),
        ...(integer(total) ? { sessionDarts: total } : {}), ...(integer(best) && (!integer(total) || best <= total) ? { sessionBestStreak: best } : {}),
        ...(integer(max, 1) ? { maximum: max } : {}), coverage: { source: children.length, classified: verified.length, excluded: children.length - verified.length }
    };
    return { n, complete, id, max, winner, start, end, roster, results, projection };
}

export function classic(ledger: Ledger, state: EvidenceNode) {
    const source = list(member(state, 'aroundTheClockSessions'));
    const ids = ledger.ids(source);
    const history = source.map(n => historyResult(ledger, n));
    ledger.lanes.classic = source.length;
    const root = member(state, 'aroundTheClockPlayerIds');
    const actors = list(root).map(a => ledger.value(a));
    const sn = member(state, 'aroundTheClockStatesByPlayer');
    const index = ledger.get(state, 'aroundTheClockCurrentPlayerIndex');
    const slot = ledger.get(state, 'aroundTheClockDartInTurn');
    const start = ledger.get(state, 'aroundTheClockStartedAt');
    const winner = ledger.get(state, 'aroundTheClockWinnerPlayerId');
    const stack = list(member(state, 'aroundTheClockUndoStack'));
    for (const n of stack) ledger.item(n, 'classic-frame', 'compatibility');
    let link: ReturnType<typeof historyResult> | undefined;
    let workspaceId: string | undefined;
    const validStack = !state.members?.has('aroundTheClockUndoStack') || member(state, 'aroundTheClockUndoStack')?.kind === 'array';
    const validWinner = !state.members?.has('aroundTheClockWinnerPlayerId') || idValue(winner);
    const present = actors.length || sn?.children.length || state.members?.has('aroundTheClockStartedAt') ||
        state.members?.has('aroundTheClockWinnerPlayerId') || stack.length || (index ?? 0) !== 0 || (slot ?? 0) !== 0 ||
        (state.members?.has('aroundTheClockPlayerIds') && root?.kind !== 'array') ||
        (state.members?.has('aroundTheClockStatesByPlayer') && sn?.kind !== 'object') || !validStack ||
        (state.members?.has('aroundTheClockCurrentPlayerIndex') && !integer(index, 0, 3)) ||
        (state.members?.has('aroundTheClockDartInTurn') && !integer(slot, 0, 2));
    if (present) {
        const states = ledger.roster(actors) ? checkpoint(ledger, sn, actors) : undefined;
        const anchor = root ?? sn ?? state;
        const good = validStack && validWinner && states && ledger.roster(actors) && typeof start === 'string' && Number.isFinite(Date.parse(start)) &&
            integer(index, 0, actors.length - 1) && integer(slot, 0, 2) && (winner === undefined || actors[index] === winner) &&
            states.every((s, i) => s.isFinished === (actors[i] === winner)) && cursor(states, index, slot, winner !== undefined);
        if (good && root) {
            let after = states;
            let turn = index;
            let dart = slot;
            const playable: { n: EvidenceNode; actor: number; dart: number; hit: boolean; prior: AroundTheClockState }[] = [];
            for (let i = stack.length - 1; i >= 0 && playable.length < 500; i--) {
                const n = stack[i];
                const won = winner !== undefined && i === stack.length - 1;
                ledger.replay(n);
                const ok = ledger.fields(n, 'statesByPlayer:o currentPlayerIndex:0-' + (actors.length - 1) + ' dartInTurn:0-2 sessionsLength:0', true, 'winnerPlayerId');
                const prior = checkpoint(ledger, member(n, 'statesByPlayer'), actors, states[0].maxTarget);
                const actor = ledger.get(n, 'currentPlayerIndex');
                const at = ledger.get(n, 'dartInTurn');
                const length = ledger.get(n, 'sessionsLength');
                if (!ok || !prior || !integer(actor, 0, actors.length - 1) || !integer(at, 0, 2) || n.members?.has('winnerPlayerId') ||
                    !cursor(prior, actor, at, false) || prior.some(s => s.isFinished) || length !== history.length - Number(winner !== undefined) ||
                    (won ? actor : at === 2 ? (actor + 1) % actors.length : actor) !== turn || (won ? at : (at + 1) % 3) !== dart ||
                    !prior.every((s, j) => j === actor || equal(s, after[j]))) break;
                const hit = equal(applyAroundTheClockDart(prior[actor], true), after[actor]);
                if (!hit && (won || !equal(applyAroundTheClockDart(prior[actor], false), after[actor]))) break;
                if (won) {
                    const result = history[length];
                    if (!result?.complete || result.winner !== actors[actor] || ids.get(result.id!) !== 1 ||
                        result.start !== start || result.max !== states[0].maxTarget || !equal(result.roster, actors) ||
                        !result.results.every((r, j) => r && r.completed === states[j].isFinished && r.targetReached ===
                            (states[j].isFinished ? states[j].maxTarget : states[j].currentTarget - 1) &&
                            r.dartsThrown === states[j].dartsThrown && r.bestStreak === states[j].bestStreak && equal(r.hitsByNumber, states[j].hitsByNumber))) break;
                    link = result;
                }
                playable.push({ n, actor, dart: at, hit, prior: prior[actor] });
                after = prior;
                turn = actor;
                dart = at;
            }
            if (playable.length !== stack.length) ledger.block('classic-undo-suffix-incomplete', anchor);
            if (winner === undefined || link) {
                workspaceId = generated('classic-workspace', ledger.archive, root);
                ledger.frames = playable.length;
                const token = Math.max(1, ledger.frames);
                ledger.tokens.classic = token;
                ledger.item(root, 'classic-workspace', 'normalized');
                ledger.bind(root, 'classic_workspace', [1], workspaceId);
                ledger.observe(root, 'workspaceIdentity', root, 'derived', 11);
                ledger.restoredClassic = {
                    id: workspaceId, token, roster: actors, index, slot, depth: ledger.frames, result: link?.id ?? null,
                    states: Object.fromEntries(actors.map((p, i) => [p, states[i]]))
                };
                ledger.row('classic_workspace', 1, workspaceId, states[0].maxTarget, start, index, slot, token, link ? String(link.id) : null);
                actors.forEach((a, i) => ledger.row('classic_workspace_players', workspaceId!, a, i, JSON.stringify(states[i])));
                playable.reverse().forEach((frame, i) => {
                    const revision = token - ledger.frames + 1 + i;
                    ledger.item(frame.n, 'classic-frame', 'normalized');
                    ledger.bind(frame.n, 'classic_undo', [workspaceId!, revision]);
                    ledger.row('classic_undo', workspaceId!, revision, actors[frame.actor], JSON.stringify(frame.prior), frame.actor, frame.dart);
                    if (frame.hit) ledger.stats.classic.undoHits++; else ledger.stats.classic.undoMisses++;
                });
                if (link) ledger.row('classic_winning_undo', workspaceId, token, String(link.id));
                ledger.gameplayGroups += 1 + actors.length + playable.length + Number(!!link);
            }
        }
        if (!workspaceId) {
            ledger.item(anchor, 'classic-workspace', 'blocker');
            ledger.block('classic-editable-state-unresolved', anchor);
        }
    }
    for (const r of history) {
        if (!r.complete || ids.get(r.id!) !== 1) {
            ledger.item(r.n, 'classic-session', 'compatibility');
            ledger.compatibility.push(r.projection);
            ledger.stats.classic.aggregateSessions++;
            if (r.projection.sessionDarts !== undefined) {
                ledger.stats.classic.recordedSessionDarts += r.projection.sessionDarts;
                ledger.stats.classic.sessionDartObservations++;
            }
            continue;
        }
        ledger.item(r.n, 'classic-session', 'normalized');
        ledger.bind(r.n, 'classic_sessions', [String(r.id)]);
        ledger.row('classic_sessions', String(r.id), r === link ? workspaceId! : null, Number(r.max), String(r.start), String(r.end), String(r.winner), r.n.sibling + 1);
        r.results.forEach((result, i) => {
            ledger.row('classic_results', String(r.id), result!.playerId, i, Number(result!.completed), result!.targetReached, result!.dartsThrown,
                result!.bestStreak, JSON.stringify(result!.hitsByNumber));
            ledger.stats.classic.verifiedResults++;
            ledger.stats.classic.hits += result!.targetReached;
            ledger.stats.classic.darts += result!.dartsThrown;
        });
        ledger.gameplayGroups++;
    }
}

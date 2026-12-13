import { list, type Ledger, type EvidenceNode, integer, idValue, fits, generated, equal, origin } from './evidence';
import { member } from './source';
import type { CompatibilityRecord } from '../repositories/historicalMembership';

type Observation = Extract<CompatibilityRecord, { kind: 'x01-aggregate' }>['visits'][number];
type Landing = { position: number; score: number; segment: number; multiplier: number };
function landing(score: unknown, seg: unknown, mul: unknown, position: number): Landing | undefined {
    if (!integer(score, 0, 60) || !integer(seg, 0, 25) || !integer(mul, 1, 3) ||
        (seg === 0 ? mul !== 1 : seg === 25 ? mul > 2 : seg > 20) || seg * mul !== score) return;
    return { score, segment: seg, multiplier: mul, position };
}
function turn(before: number, darts: Landing[]) {
    let remaining = before;
    let status = 'IN_PROGRESS';
    for (const d of darts) {
        if (status !== 'IN_PROGRESS') return;
        remaining -= d.score;
        if (remaining === 1 || remaining < 0 || (remaining === 0 && d.multiplier !== 2)) {
            status = 'BUST';
            remaining = before;
        }
        else if (!remaining) status = 'CHECKOUT';
    }
    return { status, remaining };
}
function visit(ledger: Ledger, n: EvidenceNode, parent: unknown) {
    ledger.replay(n);
    const valid = ledger.fields(n, 'id:s legId:s playerId:s createdAt:date totalScore:0-180 remainingBefore?:1 remainingAfter:0 isBust:b isCheckout:b scores:a segments?:a multipliers?:a');
    const id = ledger.get(n, 'id');
    const player = ledger.get(n, 'playerId');
    const before = ledger.get(n, 'remainingBefore');
    const after = ledger.get(n, 'remainingAfter');
    const points = ledger.get(n, 'totalScore');
    const bust = ledger.get(n, 'isBust');
    const out = ledger.get(n, 'isCheckout');
    const date = ledger.get(n, 'createdAt');
    const array = (key: string) => list(member(n, key)).map(c => ledger.value(c));
    const scores = array('scores');
    const seg = array('segments');
    const mul = array('multipliers');
    const detail = n.members?.has('segments') || n.members?.has('multipliers');
    const padded = !detail && before === undefined && scores.length === 3 && scores[1] === 0 && scores[2] === 0;
    const darts: Landing[] = [];
    if (!padded && scores.length <= 3) scores.forEach((s, i) => {
        const d = landing(s, seg[i], mul[i], i + 1);
        if (d) darts.push(d);
    });
    const counted = !padded && scores.length > 0 && scores.length <= 3 && scores.every(s => integer(s, 0, 60) &&
        (s <= 20 || s === 25 || s === 50 || (s % 2 === 0 && s <= 40) || s % 3 === 0));
    const attempted = counted ? (scores as number[]).reduce((a, b) => a + b, 0) : undefined;
    const full = counted && darts.length === scores.length && seg.length === scores.length && mul.length === scores.length;
    const parentOk = idValue(parent) && parent === ledger.get(n, 'legId');
    const consistent = parentOk && (!detail || full) && !(bust && out) &&
        !(bust === false && attempted !== undefined && integer(points) && attempted !== points) &&
        !(integer(before) && integer(after) && (bust === true ? before !== after : integer(points) && before - after !== points)) &&
        !(out === true && integer(after) && after !== 0 || out === false && after === 0) &&
        (!n.members?.has('remainingBefore') || integer(before, 1));
    if (padded) ledger.observe(n, 'scores', member(n, 'scores'), 'compatibility', 8);
    const tok = member(n, 'totalScore');
    const raw = tok && ledger.text.slice(tok.start, tok.end);
    const fraction = padded && raw && raw.length <= 32 && String(Number(raw)) === raw && Number(raw) > 0 && Number(raw) <= 180 ? Number(raw) : undefined;
    const total = integer(points, 0, 180) ? points : fraction;
    const first = list(member(n, 'scores'))[0];
    const aggregate = !padded || scores[0] === total || (first && ledger.text.slice(first.start, first.end) === raw) ? total : undefined;
    const fact: Observation = {
        source: origin(ledger.archive, n), ...(consistent && bust === true && ((aggregate ?? 0) > 0 || attempted !== undefined)
            ? { attemptedTotal: (aggregate ?? 0) > 0 ? aggregate : attempted } : {}), ...(consistent && counted ? { observedDarts: scores.length } : {}),
        ...(darts.length ? { landings: darts } : {})
    };
    return {
        n, id, player, before, after, points, bust, out, date, scores, darts, full, attempted, aggregate, consistent, fact,
        valid: valid && consistent && counted && integer(before, 1) && integer(after) && (full || (!bust && !out && after > 1))
    };
}
type V = ReturnType<typeof visit>;
function leg(ledger: Ledger, n: EvidenceNode, match: unknown) {
    const ok = ledger.fields(n, 'id:s matchId:s sequence:1 startingPlayerId:s winnerPlayerId?:s visits:a');
    const id = ledger.get(n, 'id');
    const start = ledger.get(n, 'startingPlayerId');
    const winner = ledger.get(n, 'winnerPlayerId');
    const seq = ledger.get(n, 'sequence');
    return { n, id, start, winner, seq, visits: list(member(n, 'visits')).map(v => visit(ledger, v, id)), ok: ok && ledger.get(n, 'matchId') === match };
}
type Leg = ReturnType<typeof leg>;
function scoresMap(ledger: Ledger, n: EvidenceNode | undefined, ids: string[]) {
    if (!n?.members || n.members.size !== ids.length) return;
    const result: [string, number][] = [];
    for (const id of ids) {
        const v = member(n, id);
        const score = ledger.value(v);
        if (!v || !integer(score)) return;
        ledger.observe(n, 'member', v);
        result.push([id, score]);
    }
    return Object.fromEntries(result);
}
function replay(ledger: Ledger, g: Leg, roster: string[], initial: number, editable: boolean) {
    if (!g.ok || !idValue(g.start) || !roster.includes(g.start)) return;
    let actor = roster.indexOf(g.start);
    let winner: string | undefined;
    let before = initial;
    const scores = Object.fromEntries(roster.map(a => [a, initial]));
    const ids = ledger.ids(g.visits.map(v => v.n));
    for (const v of g.visits) {
        if (winner || !v.valid || !idValue(v.id) || ids.get(v.id) !== 1 || v.player !== roster[actor] ||
            v.before !== before || (editable && !v.full)) return;
        const end = v.full ? turn(before, v.darts) : { status: 'IN_PROGRESS', remaining: before - v.attempted! };
        if (!end || end.remaining !== v.after || end.status !== (v.bust ? 'BUST' : v.out ? 'CHECKOUT' : 'IN_PROGRESS') ||
            v.points !== before - end.remaining) return;
        scores[roster[actor]] = end.remaining;
        if (v.out) winner = roster[actor];
        else {
            actor = (actor + 1) % roster.length;
            before = scores[roster[actor]];
        }
    }
    if ((g.winner ?? undefined) === winner) return { actor: roster[actor], scores, before };
}
function inspectMatch(ledger: Ledger, n: EvidenceNode, active: boolean) {
    const shape = ledger.fields(n, 'id:s mode:s startScore:1 bestOfLegs?:1 bestOfSets?:1 createdAt:date finishedAt?:date abandonedAt?:date status?:s visitCompletionPolicy?:s playerIds:a legs:a legWinsByPlayer?:o');
    const o = ledger.object(n);
    const id = ledger.get(n, 'id');
    const raw = list(member(n, 'playerIds')).map(c => ledger.value(c));
    const roster = ledger.roster(raw) ? raw : undefined;
    const initial = ledger.get(n, 'startScore');
    const best = ledger.get(n, 'bestOfLegs');
    const legs = list(member(n, 'legs')).map(c => leg(ledger, c, id));
    const distinct = ledger.ids(legs.map(g => g.n));
    const wins = Object.fromEntries((roster ?? []).map(a => [a, 0]));
    const stated = roster && scoresMap(ledger, member(n, 'legWinsByPlayer'), roster);
    const status = ledger.get(n, 'status') ?? (o.finishedAt ? 'COMPLETED' : active ? 'IN_PROGRESS' : 'ABANDONED');
    for (const [name, rule] of [['status', 12], ['bestOfLegs', 2], ['visitCompletionPolicy', 2]] as const) {
        if (!n.members?.has(name)) ledger.observe(n, name, undefined, 'derived', rule);
    }
    const threshold = Math.floor(Number(best ?? 1) / 2) + 1;
    let ok = shape && idValue(id) && fits(id) && roster !== undefined && o.mode === 'X01' && integer(initial, 1) &&
        (o.visitCompletionPolicy === undefined || o.visitCompletionPolicy === 'manual' || o.visitCompletionPolicy === 'automatic');
    for (const [i, g] of legs.entries()) {
        if (!ok || !roster || !idValue(id) || !idValue(g.id) || !idValue(g.winner) || !roster.includes(g.winner) ||
            !fits(id, g.id) || g.visits.some(v => idValue(v.id) && !fits(id, g.id as string, v.id)) ||
            distinct.get(g.id) !== 1 || g.seq !== i + 1 || g.start !== roster[i % roster.length] ||
            !replay(ledger, g, roster, Number(initial), false) || Object.values(wins).some(w => w >= threshold) ||
            g.visits.some(v => Date.parse(String(v.date)) < Date.parse(String(o.createdAt)) ||
                (o.finishedAt && Date.parse(String(v.date)) > Date.parse(String(o.finishedAt))) ||
                (o.abandonedAt && Date.parse(String(v.date)) > Date.parse(String(o.abandonedAt))))) {
            ok = false;
            break;
        }
        wins[g.winner]++;
    }
    const terminal = Object.values(wins).some(w => w >= threshold);
    ok &&= (!n.members?.has('legWinsByPlayer') || equal(stated, wins)) &&
        (status === 'COMPLETED' ? terminal && !!o.finishedAt && !o.abandonedAt && Date.parse(String(o.finishedAt)) >= Date.parse(String(o.createdAt)) :
            !terminal && !o.finishedAt && (status === 'IN_PROGRESS' ? !o.abandonedAt : status === 'ABANDONED' &&
                (!o.abandonedAt || Date.parse(String(o.abandonedAt)) >= Date.parse(String(o.createdAt)))));
    return { n, id, roster, initial: Number(initial), legs, ok, o, status, wins, threshold };
}
type Match = ReturnType<typeof inspectMatch>;
function observations(ledger: Ledger, g: Leg, m: Match) {
    const roster = m.roster ?? [];
    const remaining = new Map(roster.map(a => [a, m.initial]));
    let actor = g.ok ? roster.indexOf(String(g.start)) : -1;
    return g.visits.map((v, i) => {
        const f = { ...v.fact };
        const before = remaining.get(roster[actor]);
        if (integer(before, 1) && v.player === roster[actor] && v.consistent && integer(v.after) &&
            (v.before === undefined || v.before === before)) {
            const detailed = v.full ? turn(before, v.darts) : undefined;
            const attempted = f.attemptedTotal;
            // A proven per-dart prefix can terminate a turn even if its rings were never recorded.
            // Total-only visits have no such prefix.
            let remainingBeforeLast = before;
            const possible = v.attempted === undefined || v.scores.slice(0, -1).every(score => {
                remainingBeforeLast -= Number(score);
                return remainingBeforeLast > 1;
            });
            if (possible && v.bust === true && v.out === false && v.after === before && (v.full ? detailed?.status === 'BUST' :
                attempted !== undefined && (before - attempted < 0 || before - attempted === 1 || (before === attempted && v.points === 0)))) f.total = 0;
            if (possible && v.bust === false && v.aggregate !== undefined && before - v.aggregate === v.after &&
                (v.out === false && v.after > 1 || v.out === true && v.after === 0 && i === g.visits.length - 1 && g.winner === v.player) &&
                (!v.full || detailed?.status === (v.out ? 'CHECKOUT' : 'IN_PROGRESS'))) {
                f.total = v.aggregate;
                if (v.out) f.checkout = v.full ? 'verified-double-out' : 'legacy-reported';
            }
            if (f.total !== undefined) {
                remaining.set(roster[actor], v.after);
                actor = (actor + 1) % roster.length;
            } else actor = -1;
        } else actor = -1;
        f.eligibility = {
            creditedScore: f.total !== undefined, dartCount: f.observedDarts !== undefined, landings: !!f.landings?.length,
            legacyCheckout: f.checkout === 'legacy-reported', doubleOut: f.checkout === 'verified-double-out'
        };
        return f;
    });
}
function tally(ledger: Ledger, f: Observation, v: V) {
    const s = ledger.stats.x01;
    s.visits++;
    if (f.total !== undefined) {
        s.creditedVisits++;
        s.creditedPoints += f.total;
    }
    const attempt = f.attemptedTotal ?? (f.total !== undefined && !v.bust ? v.aggregate : v.attempted);
    if (attempt !== undefined) {
        s.attemptedVisits++;
        s.attemptedPoints += attempt;
    }
    if (f.observedDarts !== undefined) {
        s.knownCountVisits++;
        s.knownDarts += f.observedDarts;
        if (f.total !== undefined) {
            s.averageDarts += f.observedDarts;
            s.averagePoints += f.total;
        }
    } else s.unknownCountVisits++;
    for (const d of f.landings ?? []) {
        s.landings++;
        s.misses += Number(d.segment === 0);
        s.doubles += Number(d.multiplier === 2);
        s.bulls += Number(d.segment === 25);
    }
    s.modernFinishes += Number(f.checkout === 'verified-double-out');
    s.legacyFinishes += Number(f.checkout === 'legacy-reported');
}
function compatibility(ledger: Ledger, m: Match) {
    ledger.item(m.n, 'x01-match', 'compatibility');
    const visits = m.legs.flatMap(g => {
        ledger.item(g.n, 'x01-leg', 'compatibility');
        const facts = observations(ledger, g, m);
        g.visits.forEach((v, i) => {
            ledger.item(v.n, 'x01-visit', 'compatibility');
            tally(ledger, facts[i], v);
        });
        return facts;
    });
    projection(ledger, m.n, visits);
}
function projection(ledger: Ledger, n: EvidenceNode, visits: Observation[]) {
    const classified = visits.filter(f => f.total !== undefined || f.attemptedTotal !== undefined || f.observedDarts !== undefined || f.landings?.length || f.checkout).length;
    ledger.compatibility.push({ kind: 'x01-aggregate', origin: origin(ledger.archive, n), visits, coverage: { source: visits.length, classified, excluded: visits.length - classified } });
}
function emitLeg(ledger: Ledger, m: Match, g: Leg) {
    const mid = String(m.id);
    const lid = String(g.id);
    ledger.item(g.n, 'x01-leg', 'normalized');
    ledger.bind(g.n, 'x01_legs', [mid, lid]);
    ledger.row('x01_legs', mid, lid, Number(g.seq), String(g.start), g.winner === undefined ? null : String(g.winner));
    ledger.gameplayGroups++;
    const counts = new Map<string, number>();
    for (const [i, v] of g.visits.entries()) {
        const id = String(v.id);
        const actor = String(v.player);
        ledger.item(v.n, 'x01-visit', 'normalized');
        ledger.bind(v.n, 'x01_visits', [mid, lid, id]);
        ledger.row('x01_visits', mid, lid, id, i + 1, actor, Number(v.points), Number(v.before), Number(v.after), Number(v.bust), Number(v.out),
            v.scores.length, String(v.date));
        const seen = counts.get(actor) ?? 0;
        v.scores.forEach((s, j) => {
            const d = v.darts.find(d => d.position === j + 1);
            ledger.row('x01_visit_darts', mid, lid, id, j + 1, Number(s), d?.segment ?? null, d?.multiplier ?? null, null, null);
            if (m.status === 'COMPLETED' && seen + j < 9) {
                ledger.stats.x01.firstNineDarts++;
                if (!v.bust) ledger.stats.x01.firstNinePoints += Number(s);
            }
        });
        counts.set(actor, seen + v.scores.length);
        tally(ledger, { ...v.fact, total: Number(v.points), ...(v.out ? { checkout: 'verified-double-out' as const } : {}) }, v);
        ledger.gameplayGroups++;
    }
    ledger.stats.x01.winningLegsWithDartCount += Number(m.status === 'COMPLETED' && idValue(g.winner));
}
function emit(ledger: Ledger, m: Match) {
    const id = String(m.id);
    const o = m.o;
    ledger.item(m.n, 'x01-match', 'normalized');
    ledger.bind(m.n, 'x01_matches', [id]);
    ledger.row('x01_matches', id, m.initial, typeof o.bestOfLegs === 'number' ? o.bestOfLegs : null, typeof o.bestOfSets === 'number' ? o.bestOfSets : null,
        String(m.status), String(o.createdAt), typeof o.finishedAt === 'string' ? o.finishedAt : null, typeof o.abandonedAt === 'string' ? o.abandonedAt : null,
        typeof o.visitCompletionPolicy === 'string' ? o.visitCompletionPolicy : null);
    m.roster!.forEach((id, i) => ledger.row('x01_match_players', String(m.id), id, i));
    ledger.gameplayGroups++;
    for (const g of m.legs) emitLeg(ledger, m, g);
}
function alias(ledger: Ledger, a: EvidenceNode, b: EvidenceNode, kind: string) {
    ledger.item(a, kind, 'duplicate', b);
    ledger.observe(a, 'alias', a, 'duplicate', 6, 'value', b);
}
function workspace(ledger: Ledger, state: EvidenceNode, m: Match, n: EvidenceNode, idNode: EvidenceNode) {
    if (!m.ok || !m.roster || m.status !== 'IN_PROGRESS' || m.o.bestOfSets !== undefined) return;
    const roster = m.roster;
    const id = ledger.value(idNode);
    const actor = ledger.get(n, 'currentPlayerId');
    const winner = ledger.get(n, 'winnerPlayerId');
    ledger.observe(state, 'currentLegWins', member(state, 'currentLegWins'), member(state, 'currentLegWins')?.kind === 'object' ? 'exact' : 'blocker',
        member(state, 'currentLegWins')?.kind === 'object' ? 1 : 4);
    const shape = ledger.fields(n, 'currentPlayerId:s winnerPlayerId?:s startScore:1 turnStartRemaining:1 turnStatus:s playerOrder:a scoresByPlayer:o visits:a turnDarts:a');
    const saved = scoresMap(ledger, member(n, 'scoresByPlayer'), roster);
    const wins = scoresMap(ledger, member(state, 'currentLegWins'), roster);
    const archived = m.legs.find(g => g.id === id);
    const seq = archived?.seq ?? m.legs.length + 1;
    const startIndex = (Number(seq) - 1) % roster.length;
    const g: Leg = { n, id, start: roster[startIndex], winner, seq, visits: list(member(n, 'visits')).map(v => visit(ledger, v, id)), ok: true };
    g.visits.forEach(v => ledger.item(v.n, 'x01-visit', 'compatibility'));
    const draft = list(member(n, 'turnDarts')).map((d, i) => {
        const valid = ledger.fields(d, 'score:0-60 segment:0-25 multiplier:1-3');
        return valid ? landing(ledger.get(d, 'score'), ledger.get(d, 'segment'), ledger.get(d, 'multiplier'), i + 1) : undefined;
    });
    const order = [...roster.slice(startIndex), ...roster.slice(0, startIndex)];
    const r = replay(ledger, g, roster, m.initial, true);
    const valid = shape && idValue(id) && fits(String(m.id), id) && g.visits.every(v => idValue(v.id) && fits(String(m.id), id, v.id)) &&
        equal(ledger.object(n).playerOrder, order) && ledger.get(n, 'startScore') === m.initial && equal(wins, m.wins) && actor === r?.actor &&
        ledger.get(n, 'turnStartRemaining') === r?.before && draft.length <= 3 && draft.every(d => !!d) &&
        g.visits.every(v => Date.parse(String(v.date)) >= Date.parse(String(m.o.createdAt)));
    if (valid && r && typeof actor === 'string') {
        if (winner === undefined && !archived) {
            const result = turn(r.before, draft as Landing[]);
            const scores = result && { ...r.scores, [actor]: result.remaining };
            if (result && result.status === ledger.get(n, 'turnStatus') && equal(scores, saved) &&
                (m.o.visitCompletionPolicy === 'manual' || (result.status === 'IN_PROGRESS' && draft.length < 3))) {
                return { g, id, seq: Number(seq), actor, before: r.before, status: result.status, scores: saved!, draft: draft as Landing[] };
            }
        } else if (idValue(winner) && !draft.length && g.visits.length && g.visits[g.visits.length - 1].out && equal(saved, r.scores) &&
            ledger.get(n, 'turnStatus') === 'IN_PROGRESS' && (!archived || archived === m.legs[m.legs.length - 1] &&
                equal(archived.visits.map(v => ledger.object(v.n)), g.visits.map(v => ledger.object(v.n)))) &&
            (m.wins[winner] + Number(!archived)) < m.threshold) {
            const newId = generated('x01-recovered-leg', ledger.archive, idNode);
            const next = Number(seq) + 1;
            if (newId !== id && !m.legs.some(g => g.id === newId) && fits(String(m.id), newId)) return {
                g, id: newId, seq: next, archived,
                actor: roster[(next - 1) % roster.length], before: m.initial, status: 'IN_PROGRESS',
                scores: Object.fromEntries(roster.map(p => [p, m.initial])), draft: [] as Landing[]
            };
        }
    }
    if (g.visits.length) projection(ledger, n, observations(ledger, g, m));
}

export function x01(ledger: Ledger, state: EvidenceNode) {
    const history = list(member(state, 'matches'));
    const matches = history.map(n => inspectMatch(ledger, n, false));
    const counts = ledger.ids(history);
    const active = member(state, 'currentMatch');
    const checkpoint = member(state, 'currentLegState');
    const legId = member(state, 'currentLegId');
    const m = active?.kind === 'object' ? inspectMatch(ledger, active, true) : undefined;
    const count = m && counts.get(m.id!) || 0;
    const canonical = count === 1 ? matches.find(h => h.id === m?.id) : undefined;
    if (canonical && !canonical.n.members?.has('status') && canonical.status === 'ABANDONED') canonical.status = 'IN_PROGRESS';
    const same = m && canonical && m.ok && canonical.ok && equal({ ...m.o, status: m.status }, { ...canonical.o, status: canonical.status });
    const open = m && checkpoint?.kind === 'object' && legId?.kind === 'string' && (!count || same) ? workspace(ledger, state, m, checkpoint, legId) : undefined;
    if (!open && ['currentMatch', 'currentLegState', 'currentLegId'].some(k => state.members?.has(k))) {
        const anchor = checkpoint ?? legId ?? state;
        ledger.item(anchor, 'x01-workspace', 'blocker');
        ledger.block('x01-editable-state-unresolved', anchor);
    }
    for (const h of matches) {
        if (h.ok && counts.get(h.id!) === 1 && (h.status !== 'IN_PROGRESS' || (!!open && h === canonical))) emit(ledger, h);
        else compatibility(ledger, h);
    }
    if (!m) return;
    if (!open || !legId) {
        compatibility(ledger, m);
        return;
    }
    const duplicateLeg = (a: Leg, b: Leg) => {
        alias(ledger, a.n, b.n, 'x01-leg');
        a.visits.forEach((v, j) => alias(ledger, v.n, b.visits[j].n, 'x01-visit'));
    };
    if (same && canonical) {
        alias(ledger, m.n, canonical.n, 'x01-match');
        m.legs.forEach((g, i) => duplicateLeg(g, canonical.legs[i]));
    } else emit(ledger, m);
    if (open.archived) duplicateLeg(open.g, (canonical ?? m).legs[(canonical ?? m).legs.length - 1]); else emitLeg(ledger, m, open.g);
    ledger.item(legId, 'x01-workspace', 'normalized');
    ledger.bind(legId, 'x01_workspace', [1]);
    if (open.id !== open.g.id) {
        ledger.bind(legId, 'x01_legs', [String(m.id), open.id], open.id);
        ledger.observe(legId, 'workspaceIdentity', legId, 'derived', 11);
        ledger.row('x01_legs', String(m.id), open.id, open.seq, open.actor, null);
        ledger.gameplayGroups++;
    }
    for (let count = open.draft.length - 1; count >= 0; count--) {
        const prefix = turn(open.before, open.draft.slice(0, count))!;
        ledger.draftUndo.push({ count, remaining: prefix.remaining, status: prefix.status });
    }
    ledger.tokens.x01 = Math.max(1, ledger.frames);
    ledger.restoredX01 = {
        match: m.id, leg: open.id, token: ledger.tokens.x01, actor: open.actor, before: open.before, status: open.status,
        scores: open.scores, draft: open.draft.map(({ score, segment, multiplier }) => ({ score, segment, multiplier })),
        visits: open.id === open.g.id ? open.g.visits.map(v => v.id) : []
    };
    ledger.row('x01_workspace', 1, String(m.id), open.id, open.actor, open.before, open.status, ledger.tokens.x01);
    for (const [id, remaining] of Object.entries(open.scores)) ledger.row('x01_workspace_scores', 1, String(m.id), id, remaining);
    open.draft.forEach((d, i) => ledger.row('x01_workspace_darts', 1, i + 1, d.score, d.segment, d.multiplier, null, null));
    ledger.gameplayGroups++;
}

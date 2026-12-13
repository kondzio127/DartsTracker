import { type Ledger, type EvidenceNode, origin, list, fits, idValue, integer } from './evidence';
import { member } from './source';

type Landing = { kind: 'miss' } | { kind: 'bull'; multiplier: number } | { kind: 'number'; segment: number; multiplier: number };
type Input = { kind: 'dart'; source: string; landing: Landing } | { kind: 'reported-outcome'; outcome: string };
function readAttempt(ledger: Ledger, n: EvidenceNode) {
    const ok = ledger.fields(n, 'ordinal:1 playerId:s input:o');
    if (!ok) return;
    const input = member(n, 'input')!;
    const target = member(input, 'intendedTarget');
    const kind = ledger.get(input, 'kind');
    const source = ledger.get(input, 'source');
    const outcome = ledger.get(input, 'outcome');
    const quick = kind === 'reported-outcome' && !input.members?.has('landing') && !input.members?.has('source');
    const detailed = kind === 'dart' && !input.members?.has('outcome');
    const validInput = ledger.fields(input, 'kind:s intendedTarget:o' + (quick ? ' outcome:s' : detailed ? ' landing:o' : ''), true, 'outcome source landing');
    if (!target || target.kind !== 'object') return;
    const validTarget = ledger.fields(target, 'kind:s segment:1-20');
    const segment = ledger.get(target, 'segment');
    if (!validTarget || ledger.get(target, 'kind') !== 'any-ring' || !integer(segment, 1, 20)) return;
    let observation: Input | undefined;
    if (quick && (outcome === 'hit' || outcome === 'target-missed')) observation = { kind: 'reported-outcome', outcome };
    if (detailed) {
        const node = member(input, 'landing');
        if (!node || node.kind !== 'object') return;
        const variant = ledger.get(node, 'kind');
        const number = ledger.get(node, 'segment');
        const mult = ledger.get(node, 'multiplier');
        let landing: Landing | undefined;
        const valid = ledger.fields(node, 'kind:s' + (variant === 'number' ? ' segment:1-20 multiplier:1-3' :
            variant === 'bull' && !node.members?.has('segment') ? ' multiplier:1-2' : ''), true, 'segment multiplier');
        if (variant === 'miss' && !node.members?.has('segment') && !node.members?.has('multiplier')) landing = { kind: 'miss' };
        if (variant === 'bull' && !node.members?.has('segment') && integer(mult, 1, 2)) landing = { kind: 'bull', multiplier: mult };
        if (variant === 'number' && integer(number, 1, 20) && integer(mult, 1, 3)) landing = { kind: 'number', segment: number, multiplier: mult };
        if (valid) {
            const sourceOk = ledger.fields(input, 'source:s', true, 'kind intendedTarget landing');
            if (sourceOk && (source === 'dartboard' || source === 'keypad') && landing) observation = { kind: 'dart', source, landing };
        }
    }
    if (validInput && observation) return {
        ordinal: ledger.get(n, 'ordinal') as number, playerId: ledger.get(n, 'playerId') as string,
        input: { ...observation, intendedTarget: { kind: 'any-ring', segment } }
    };
}

export function practice(ledger: Ledger, state: EvidenceNode) {
    const p = member(state, 'practice');
    if (!p && !state.members?.has('practice')) {
        ledger.observe(state, 'practice', undefined, 'derived', 2);
        return;
    }
    if (!p || p.kind !== 'object') {
        if (p) ledger.item(p, 'practice-payload', 'blocker');
        ledger.block('practice-payload-unresolved', p ?? state);
        return;
    }
    const validPayload = ledger.fields(p, 'version:1-2 history:a current?:o reviewSessionId?:s');
    const version = ledger.get(p, 'version');
    if (version !== 1 && version !== 2) {
        ledger.item(p, 'practice-payload', 'unsupported');
        ledger.compatibility.push({ kind: 'opaque', origin: origin(ledger.archive, p) });
        ledger.block('practice-unsupported-payload', p);
        return;
    }
    ledger.format = version;
    ledger.bind(p, 'practice_format', [1]);
    ledger.item(p, 'practice-payload', 'normalized');
    const history = list(member(p, 'history'));
    const current = member(p, 'current');
    const review = ledger.get(p, 'reviewSessionId');
    ledger.lanes.standard = history.length;
    const sessions = current?.kind === 'object' ? [...history, current] : history;
    const ids = ledger.ids(sessions);
    let restored = false;
    for (const n of sessions) {
        const valid = ledger.fields(n, 'id:s mode:s rulesRevision:1 createdAt:date status:s endedAt?:date winnerPlayerId?:s playerIds:a nextOrdinal:1 attempts:a');
        const id = ledger.get(n, 'id');
        const status = ledger.get(n, 'status');
        const before = ledger.get(n, 'createdAt');
        const after = ledger.get(n, 'endedAt');
        const winner = ledger.get(n, 'winnerPlayerId');
        const roster = list(member(n, 'playerIds')).map(child => ledger.value(child));
        const next = ledger.get(n, 'nextOrdinal');
        const supported = ledger.get(n, 'mode') === 'around-the-clock' && ledger.get(n, 'rulesRevision') === 1;
        const attempts = list(member(n, 'attempts'));
        const ordinals = ledger.ids(attempts, 'ordinal');
        const parsed = attempts.map(a => {
            ledger.replay(a);
            return supported ? readAttempt(ledger, a) : undefined;
        });
        const accepted: NonNullable<ReturnType<typeof readAttempt>>[] = [];
        let lastOrdinal = 0;
        let terminal: string | undefined;
        const targets = new Map(roster.map(id => [id, 1]));
        if (ledger.roster(roster) && integer(next, 1)) for (const a of parsed) {
            if (!a || terminal || a.ordinal <= lastOrdinal || a.ordinal >= next || ordinals.get(a.ordinal) !== 1 ||
                roster[Math.floor(accepted.length / 3) % roster.length] !== a.playerId ||
                targets.get(a.playerId) !== a.input.intendedTarget.segment || (version === 1 && a.input.kind !== 'dart')) break;
            const target = a.input.intendedTarget.segment;
            const hit = a.input.kind === 'reported-outcome' ? a.input.outcome === 'hit' : a.input.landing.kind === 'number' && a.input.landing.segment === target;
            if (hit) {
                targets.set(a.playerId, target + 1);
                if (target === 20) terminal = a.playerId;
            }
            lastOrdinal = a.ordinal;
            accepted.push(a);
            const s = ledger.stats.standard;
            s.hits += Number(hit);
            if (a.input.kind === 'dart') {
                s.detailed++;
                s.misses += Number(a.input.landing.kind === 'miss');
                s.offTarget += Number(!hit && a.input.landing.kind !== 'miss');
            } else s.quick++;
        }
        const s = ledger.stats.standard;
        s.sourceAttempts += attempts.length;
        s.replayed += accepted.length;
        s.excluded += attempts.length - accepted.length;
        const inHistory = n !== current;
        const complete = valid && supported && idValue(id) && fits(id) && ids.get(id) === 1 &&
            ledger.roster(roster) && accepted.length === attempts.length && accepted.every(a => fits(id, a.ordinal)) &&
            (inHistory ? (status === 'abandoned' || status === 'completed') && typeof after === 'string' && Date.parse(after) >= Date.parse(String(before))
                : (status === 'active' || status === 'paused') && after === undefined) &&
            (status === 'completed' ? idValue(winner) && winner === terminal : winner === undefined && !terminal);
        const editable = complete && validPayload && !(current && review !== undefined) &&
            (!inHistory || (id === review && status === 'completed'));
        const admitted = complete && (inHistory || editable);
        ledger.item(n, 'practice-session', admitted ? 'normalized' : inHistory ? 'compatibility' : 'blocker');
        attempts.forEach((a, i) => ledger.item(a, 'practice-attempt', i >= accepted.length ? 'unsupported' : admitted ? 'normalized' : 'compatibility'));
        if (!admitted) {
            ledger.compatibility.push(supported ? {
                kind: 'standard-replay-prefix', origin: origin(ledger.archive, n), payloadVersion: version, rulesRevision: 1,
                verifiedAttemptNodes: attempts.slice(0, accepted.length).map(a => origin(ledger.archive, a)),
                ...(accepted.length < attempts.length ? { firstExcluded: origin(ledger.archive, attempts[accepted.length]) } : {}),
                coverage: { source: attempts.length, classified: accepted.length, excluded: attempts.length - accepted.length },
                detailedLandings: accepted.filter(a => a.input.kind === 'dart').length, attempts: accepted
            } : { kind: 'opaque', origin: origin(ledger.archive, n) });
            continue;
        }
        ledger.bind(n, 'practice_sessions', [id]);
        ledger.row('practice_sessions', id, 'around-the-clock', 1, String(before), String(status), typeof after === 'string' ? after : null,
            typeof winner === 'string' ? winner : null, inHistory ? n.sibling + 1 : null, Number(next), roster.length + attempts.length);
        roster.forEach((player, i) => ledger.row('practice_participants', id, player, i));
        accepted.forEach((a, i) => {
            const { input } = a;
            const landing = input.kind === 'dart' ? input.landing : undefined;
            ledger.bind(attempts[i], 'practice_attempts', [id, a.ordinal]);
            ledger.observe(attempts[i], 'ordinalSlot', attempts[i], 'derived', 9);
            ledger.row('practice_attempts', id, a.ordinal, a.playerId, input.intendedTarget.segment,
                input.kind === 'dart' ? 'detailed' : 'reported-outcome', input.kind === 'reported-outcome' ? input.outcome : null,
                input.kind === 'dart' ? input.source : null, landing?.kind ?? null, landing?.kind === 'number' ? landing.segment : null,
                landing && landing.kind !== 'miss' ? landing.multiplier : null);
        });
        ledger.gameplayGroups += 2 + attempts.length;
        if (editable) {
            restored = true;
            ledger.bind(n, 'practice_workspace', [1]);
            ledger.tokens.practice = Math.max(1, ledger.frames);
            const position = accepted.length - Number(!!terminal);
            ledger.restoredPractice = {
                id, status, roster, next, token: ledger.tokens.practice, attempts: accepted, review: inHistory,
                targets: Object.fromEntries([...targets].map(([p, t]) => [p, t - 1])), winner: terminal ?? null,
                index: Math.floor(position / 3) % roster.length, slot: position % 3
            };
            ledger.row('practice_workspace', 1, id, ledger.tokens.practice);
            ledger.gameplayGroups++;
        }
    }
    if (!validPayload || ((p.members?.has('current') || p.members?.has('reviewSessionId')) && !restored)) {
        ledger.block('practice-editable-state-unresolved', current ?? member(p, 'reviewSessionId') ?? p);
    }
}

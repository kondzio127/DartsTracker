import type { ClockProgress, PracticeAttempt, PracticeObservation } from '../../types/practice';
import { clockTarget } from '../../types/practice';
import { applyClockAttempt, clockTurn, validatePracticeObservation } from '../../engine/practiceAroundTheClock';
import { validateIntendedTarget } from '../../engine/scoringValidation';
import { row, uniqueIds, type HistoricalMapping, type RecordView } from './mappingEvidence';
import type { SourceNode } from './sourceIndex';

function inspectAttempt(map: HistoricalMapping, node: SourceNode) {
    const view = map.object(node, ['ordinal', 'playerId', 'input'], true);
    const ordinal = view.number('ordinal', 1);
    const playerId = view.text('playerId');
    const inputNode = view.use('input', 'object');
    if (!view.valid || !inputNode || ordinal === undefined || playerId === undefined) return;
    const input = map.object(inputNode, ['kind', 'outcome', 'source', 'landing', 'intendedTarget'], true);
    const kind = input.text('kind');
    const targetNode = input.use('intendedTarget', 'object');
    if (!targetNode) return;
    const target = map.object(targetNode, ['kind', 'segment'], true);
    const intendedTarget = validateIntendedTarget({ kind: target.text('kind'), segment: target.number('segment', 1, 20) });
    if (!target.valid || !intendedTarget.valid || intendedTarget.value.kind !== 'any-ring') return;
    let observation: PracticeObservation | undefined;
    if (kind === 'reported-outcome' && !input.has('source') && !input.has('landing')) {
        observation = validatePracticeObservation({ kind, outcome: input.text('outcome') });
    } else if (kind === 'dart' && !input.has('outcome')) {
        const landingNode = input.use('landing', 'object');
        if (!landingNode) return;
        const landing = map.object(landingNode, ['kind', 'segment', 'multiplier'], true);
        const landingKind = landing.text('kind');
        const raw = landingKind === 'miss' && !landing.has('segment') && !landing.has('multiplier') ? { kind: 'miss' }
            : landingKind === 'bull' && !landing.has('segment') ? { kind: 'bull', multiplier: landing.number('multiplier', 1, 2) }
                : landingKind === 'number' ? { kind: 'number', segment: landing.number('segment', 1, 20), multiplier: landing.number('multiplier', 1, 3) }
                    : undefined;
        if (landing.valid) observation = validatePracticeObservation({ kind, source: input.text('source'), landing: raw });
    }
    if (input.valid && observation) return { playerId, ordinal, input: { ...observation, intendedTarget: intendedTarget.value } } satisfies PracticeAttempt;
}

function inspectSession(map: HistoricalMapping, view: RecordView, version: 1 | 2, history: boolean) {
    const id = view.text('id');
    const mode = view.text('mode');
    const rules = view.number('rulesRevision', 1);
    const createdAt = view.time('createdAt');
    const status = view.text('status');
    const endedAt = view.time('endedAt', true);
    const winner = view.text('winnerPlayerId', true);
    const roster = map.roster(view.array('playerIds'), 4);
    const nextOrdinal = view.number('nextOrdinal', 1);
    const attempts = view.array('attempts') ?? [];
    const terminal = status === 'abandoned' || status === 'completed';
    const node = view.node;
    const knownRules = mode === 'around-the-clock' && rules === 1;
    const parsed = attempts.map(entry => {
        map.replay(entry);
        return knownRules ? inspectAttempt(map, entry) : undefined;
    });
    const ordinalCounts = uniqueIds(attempts, attempt => {
        const ordinal = map.index.entries(attempt).filter(member => member.name === 'ordinal');
        const value = ordinal.length === 1 ? map.index.integer(ordinal[0]) : undefined;
        return value === undefined ? undefined : String(value);
    });
    const accepted: { node: SourceNode; attempt: PracticeAttempt; slot: number }[] = [];
    let previous = 0;
    let progress: ClockProgress | undefined = roster && { completedTargets: Object.fromEntries(roster.map(id => [id, 0])),
        playerIndex: 0, dartSlot: 0 };
    if (roster && progress && nextOrdinal !== undefined) {
        const format = { playerIds: roster };
        for (const [index, attempt] of parsed.entries()) {
            const turn = clockTurn(format, progress);
            if (!turn || !attempt || attempt.playerId !== turn.playerId || attempt.ordinal <= previous ||
                attempt.ordinal >= nextOrdinal || ordinalCounts.get(String(attempt.ordinal)) !== 1 ||
                attempt.input.intendedTarget.segment !== turn.target.segment || (version === 1 && attempt.input.kind !== 'dart')) break;
            accepted.push({ node: attempts[index], attempt, slot: turn.dartSlot });
            previous = attempt.ordinal;
            progress = applyClockAttempt(format, progress, turn, attempt.input);
        }
    }
    const shape = view.valid && id !== undefined && knownRules && createdAt !== undefined && roster !== undefined &&
        nextOrdinal !== undefined && (history ? terminal : status === 'active' || status === 'paused') &&
        (terminal ? endedAt !== undefined && Date.parse(endedAt) >= Date.parse(createdAt) : endedAt === undefined) &&
        (status === 'completed' ? winner !== undefined && winner === progress?.winnerPlayerId : winner === undefined && !progress?.winnerPlayerId);
    return { node, id, createdAt, status, endedAt, winner, roster, nextOrdinal, attempts, accepted, knownRules,
        valid: shape && accepted.length === attempts.length };
}

export function mapPractice(map: HistoricalMapping, state: RecordView) {
    const node = state.get('practice');
    const payload = state.use('practice', 'object', true);
    if (!node && !state.has('practice')) {
        map.decision(state.node, 'practice', undefined, 'derived', 'default');
        return;
    }
    if (!payload) {
        if (node) map.item(node, 'practice-payload', 'blocker');
        map.block('practice-payload-unresolved', node ?? state.node);
        return;
    }
    const view = map.object(payload, ['version', 'history', 'current', 'reviewSessionId'], true);
    const version = view.number('version', 1, 2);
    const historyNodes = view.array('history');
    const current = view.use('current', 'object', true);
    const reviewNode = view.use('reviewSessionId', 'string', true);
    const review = reviewNode && view.text('reviewSessionId');
    if (version !== 1 && version !== 2) {
        map.item(payload, 'practice-payload', 'unsupported');
        map.result.compatibility.set(payload.id, { kind: 'opaque', origin: map.origin(payload) });
        map.block('practice-unsupported-payload', payload);
        return;
    }
    map.item(payload, 'practice-payload', 'normalized');
    map.bind(payload, 'practice_format', [1]);
    map.result.practiceVersion = version;
    map.result.practiceHistory = historyNodes?.length ?? 0;
    const nodes = current ? [...(historyNodes ?? []), current] : historyNodes ?? [];
    const sessions = nodes.map(node => inspectSession(map, map.object(node,
        ['id', 'mode', 'rulesRevision', 'playerIds', 'createdAt', 'endedAt', 'status', 'winnerPlayerId', 'attempts', 'nextOrdinal'], true),
        version, node !== current));
    const ids = uniqueIds(sessions, session => session.id);
    let restored = false;
    for (const session of sessions) {
        const { node, id, roster, createdAt, status, endedAt, winner, nextOrdinal, accepted, attempts } = session;
        const inHistory = node !== current;
        const candidate = node === current || (id !== undefined && id === review);
        const editable = candidate && view.valid && !(current && reviewNode) && session.valid && ids.get(id!) === 1 &&
            (inHistory ? status === 'completed' : true);
        const normalized = session.valid && ids.get(id!) === 1 && (inHistory || editable);
        map.item(node, 'practice-session', normalized ? 'normalized' : inHistory ? 'compatibility' : 'blocker');
        const classified = new Set(accepted.map(entry => entry.node.id));
        for (const attempt of attempts) {
            map.item(attempt, 'practice-attempt', classified.has(attempt.id) ? normalized ? 'normalized' : 'compatibility' : 'unsupported');
        }
        if (!normalized) {
            map.result.compatibility.set(node.id, session.knownRules ? { kind: 'standard-replay-prefix', origin: map.origin(node),
                payloadVersion: version, rulesRevision: 1, verifiedAttemptNodes: accepted.map(entry => map.origin(entry.node)),
                firstExcluded: attempts[accepted.length] && map.origin(attempts[accepted.length]),
                coverage: { source: attempts.length, classified: accepted.length, excluded: attempts.length - accepted.length },
                detailedLandings: accepted.filter(entry => entry.attempt.input.kind === 'dart').length,
                attempts: accepted.map(entry => entry.attempt) } : { kind: 'opaque', origin: map.origin(node) });
            continue;
        }
        map.bind(node, 'practice_sessions', [id!]);
        map.result.gameplay.push([
            row('practice_sessions', id!, 'around-the-clock', 1, createdAt!, 'active', null, null, null, nextOrdinal!, 0),
            ...roster!.map((playerId, position) => row('practice_participants', id!, playerId, position)),
        ]);
        for (const entry of accepted) {
            const { ordinal, playerId, input } = entry.attempt;
            const prefix = [id!, ordinal, playerId, input.intendedTarget.segment] as const;
            map.bind(entry.node, 'practice_attempts', [id!, ordinal]);
            map.decision(entry.node, 'ordinalSlot', entry.node, 'derived', 'replay');
            if (input.kind === 'reported-outcome') {
                map.result.gameplay.push([row('practice_attempts', ...prefix, 'reported-outcome', input.outcome, null, null, null, null)]);
            } else {
                const { landing } = input;
                map.result.gameplay.push([row('practice_attempts', ...prefix, 'detailed', null, input.source, landing.kind,
                    landing.kind === 'number' ? landing.segment : null, landing.kind === 'miss' ? null : landing.multiplier)]);
            }
        }
        map.result.gameplay.push([row('practice_sessions#status', status!, endedAt ?? null, winner ?? null,
            inHistory ? node.sibling + 1 : null, id!)]);
        if (editable) {
            restored = true;
            map.bind(node, 'practice_workspace', [1]);
            map.result.gameplay.push([row('practice_workspace', 1, id!, 0)]); // Token assigned from the shared baseline.
        }
    }
    if (!view.valid || ((view.has('current') || view.has('reviewSessionId')) && !restored)) {
        map.block('practice-editable-state-unresolved', current ?? reviewNode ?? payload);
    }
}

import { applyClockAttempt, clockTurn, isRecord, replayClock, validatePracticeObservation } from '../engine/practiceAroundTheClock';
import type { ClockProgress, ClockTurn, PracticeAttempt, PracticeData, PracticeObservation, PracticeSession } from '../types/practice';

const emptyPractice: PracticeData = { version: 1, history: [] };
type PracticeView = { data?: PracticeData; writable: boolean };
const viewCache = new WeakMap<object, PracticeView>();
const validDate = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));

function sessionShape(value: unknown): value is PracticeSession {
    if (!isRecord(value) || typeof value.id !== 'string' || !value.id
        || value.mode !== 'around-the-clock' || value.rulesRevision !== 1 || !validDate(value.createdAt)
        || !Array.isArray(value.playerIds) || value.playerIds.length < 1 || value.playerIds.length > 4
        || !value.playerIds.every(id => typeof id === 'string' && id.length > 0)
        || new Set(value.playerIds).size !== value.playerIds.length || !Array.isArray(value.attempts)
        || typeof value.nextOrdinal !== 'number' || !Number.isSafeInteger(value.nextOrdinal) || value.nextOrdinal < 1) return false;
    switch (value.status) {
        case 'active':
        case 'paused': return value.endedAt === undefined && value.winnerPlayerId === undefined;
        case 'abandoned': return validDate(value.endedAt) && value.winnerPlayerId === undefined;
        case 'completed': return validDate(value.endedAt) && value.playerIds.includes(value.winnerPlayerId);
        default: return false;
    }
}

/** The store retains the original payload even if the view cannot safely edit it. */
export function readPractice(value: unknown): PracticeView {
    if (value === undefined) return { data: emptyPractice, writable: true };
    if (!isRecord(value)) return { writable: false };
    const cached = viewCache.get(value);
    if (cached) return cached;
    if ((value.version !== 1 && value.version !== 2) || !Array.isArray(value.history) || !value.history.every(sessionShape)
        || (value.current !== undefined && !sessionShape(value.current))) return { writable: false };
    const data = value as PracticeData;
    const { current, history, reviewSessionId } = data;
    if (data.version === 1 && [...history, ...(current ? [current] : [])].some(session =>
        session.attempts.some(row => row?.input?.kind === 'reported-outcome'))) return { writable: false };
    const ids = [...history.map(session => session.id), ...(current ? [current.id] : [])];
    const writable = new Set(ids).size === ids.length
        && (!current || ((current.status === 'active' || current.status === 'paused') && replayClock(current).complete))
        && history.every(session => (session.status === 'completed' || session.status === 'abandoned') && replayClock(session).complete)
        && (reviewSessionId === undefined || (!current && history.some(session => session.id === reviewSessionId && session.status === 'completed')));
    const result = { data, writable };
    viewCache.set(value, result);
    return result;
}

export type PracticeInputContext = Readonly<{ displayed: PracticeSession; turn: ClockTurn; gesture?: object }>;

export function capturePracticeInput(displayed: PracticeSession): PracticeInputContext | undefined {
    if (displayed.status !== 'active') return undefined;
    const replay = replayClock(displayed);
    const turn = replay.complete && clockTurn(displayed, replay.progress);
    return turn ? { displayed, turn } : undefined;
}

/** Apply the verified current turn to a replay-derived progress value. */
export function advancePracticeAttempt(session: Pick<PracticeSession, 'playerIds' | 'nextOrdinal'>, progress: ClockProgress,
    turn: ClockTurn, observation: PracticeObservation) {
    const input = validatePracticeObservation(observation);
    if (!input || session.nextOrdinal >= Number.MAX_SAFE_INTEGER) return;
    const attempt: PracticeAttempt = { ordinal: session.nextOrdinal, playerId: turn.playerId,
        input: { ...input, intendedTarget: turn.target } };
    return { attempt, progress: applyClockAttempt(session, progress, turn, input) };
}

export function recordPracticeAttempt(data: PracticeData, context: PracticeInputContext, observation: PracticeObservation, now: string) {
    const current = data.current;
    if (!current || current !== context.displayed || !isRecord(observation)) return;
    const authoritative = capturePracticeInput(current);
    if (!authoritative || authoritative.turn.playerId !== context.turn.playerId
        || authoritative.turn.dartSlot !== context.turn.dartSlot
        || authoritative.turn.target.segment !== context.turn.target.segment) return;
    const advance = advancePracticeAttempt(current, replayClock(current).progress, authoritative.turn, observation);
    if (!advance) return;
    const { attempt, progress: { winnerPlayerId } } = advance;
    const updated = { ...current, nextOrdinal: attempt.ordinal + 1, attempts: [...current.attempts, attempt] };
    const version = attempt.input.kind === 'reported-outcome' ? 2 : data.version;
    const next: PracticeData = winnerPlayerId
        ? { ...data, version, current: undefined, reviewSessionId: current.id,
            history: [...data.history, { ...updated, status: 'completed', endedAt: now, winnerPlayerId }] }
        : { ...data, version, current: updated };
    return { next, attempt, sessionId: current.id, completed: !!winnerPlayerId };
}

export type PracticeCommand =
    | { type: 'start'; playerIds: readonly string[]; replaceId?: string }
    | { type: 'pause' | 'resume' | 'abandon' | 'undo' | 'undo-winning' | 'done'; sessionId: string };

export function changePractice(data: PracticeData, command: PracticeCommand, meta: { id: string; now: string }): PracticeData | undefined {
    const { current, history, reviewSessionId } = data;
    if (command.type === 'start') {
        const { playerIds, replaceId } = command;
        if (reviewSessionId || current?.id !== replaceId || history.some(session => session.id === meta.id) || current?.id === meta.id
            || playerIds.length < 1 || playerIds.length > 4 || new Set(playerIds).size !== playerIds.length
            || playerIds.some(id => typeof id !== 'string' || !id)) return;
        return {
            ...data,
            history: current ? [...history, { ...current, status: 'abandoned', endedAt: meta.now }] : history,
            current: { id: meta.id, createdAt: meta.now, mode: 'around-the-clock', rulesRevision: 1,
                status: 'active', playerIds: [...playerIds], attempts: [], nextOrdinal: 1 },
        };
    }
    if (command.type === 'undo-winning' || command.type === 'done') {
        if (current || reviewSessionId !== command.sessionId) return;
        if (command.type === 'done') return { ...data, reviewSessionId: undefined };
        const result = history.find(session => session.id === reviewSessionId);
        if (result?.status !== 'completed') return;
        const { endedAt, winnerPlayerId, ...session } = result;
        return { ...data, reviewSessionId: undefined, history: history.filter(item => item.id !== reviewSessionId),
            current: { ...session, status: 'active', attempts: session.attempts.slice(0, -1) } };
    }
    if (!current || current.id !== command.sessionId) return;
    switch (command.type) {
        case 'pause': return current.status === 'active' ? { ...data, current: { ...current, status: 'paused' } } : undefined;
        case 'resume': return current.status === 'paused' ? { ...data, current: { ...current, status: 'active' } } : undefined;
        case 'abandon': return { ...data, current: undefined, history: [...history, { ...current, status: 'abandoned', endedAt: meta.now }] };
        case 'undo': return current.status === 'active' && current.attempts.length
            ? { ...data, current: { ...current, attempts: current.attempts.slice(0, -1) } } : undefined;
    }
}

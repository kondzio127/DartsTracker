
import { advancePracticeAttempt, changePractice } from '../../application/practiceOperations';
import { clockTurn, validatePracticeObservation } from '../../engine/practiceAroundTheClock';
import { clockTarget, type ClockProgress, type PracticeAttempt, type PracticeData, type PracticeObservation, type PracticeSession } from '../../types/practice';
import { allocateHistoryPosition } from './historyOrder';
import type { GuardedRunRequest, SqlRow } from '../databaseOwner';
import { bindableText, checkedFields, prepareIdentity, requiredText, type CommandIdentity } from './commandProtocol';
import { count, participants, timestamp, write } from './practiceSql';
import { replayVerified, type PracticeWorkspaceToken, type PracticeScoringContext, type VerifiedProgress } from './standardPracticeRecords';

export type StandardPracticeCommand = CommandIdentity & (
    | { kind: 'start'; sessionId: string; playerIds: readonly string[]; now: string; replace?: PracticeWorkspaceToken }
    | { kind: 'record'; context: PracticeScoringContext; input: PracticeObservation; now: string }
    | { kind: 'abandon'; context: PracticeWorkspaceToken; now: string }
    | { kind: 'pause' | 'resume' | 'undo' | 'undo-winning' | 'done'; context: PracticeWorkspaceToken }
);

export type StandardRejection = 'player-not-found' | 'duplicate-session-id' | 'stale-input' | 'invalid-state' | 'invalid-attempt' | 'history-limit' | 'evidence-limit';

function token(value: PracticeWorkspaceToken): PracticeWorkspaceToken {
    return { sessionId: requiredText(value.sessionId, 'session ID'), inputRevision: count(value.inputRevision, 'input revision', 1) };
}
function matches(left: PracticeWorkspaceToken, right: PracticeWorkspaceToken) {
    return left.sessionId === right.sessionId && left.inputRevision === right.inputRevision;
}

export function preparePractice(input: StandardPracticeCommand) {
    const common = ['kind', 'commandId', 'expectedRevision', 'authorityEpoch'];
    if (input?.kind === 'start') {
        checkedFields(input, [...common, 'sessionId', 'playerIds', 'now', 'replace'], 'Standard Practice start');
        const sessionId = requiredText(input.sessionId, 'session ID');
        const playerIds = participants(input.playerIds);
        const now = timestamp(input.now);
        const replace = input.replace === undefined ? undefined : tokenAfterValidation(input.replace);
        const command = { ...input, sessionId, playerIds, now, replace };
        return { command, identity: prepareIdentity(input, 'standard-practice', input.kind, [sessionId, playerIds, now, replace ?? null]) };
    }
    if (input?.kind === 'record') {
        checkedFields(input, [...common, 'context', 'input', 'now'], 'Standard Practice dart');
        checkedFields(input.context, ['sessionId', 'inputRevision', 'playerId', 'dartSlot', 'target'], 'Standard Practice scoring context');
        checkedFields(input.context.target, ['kind', 'segment'], 'Standard Practice target');
        if (input.context.target.kind !== 'any-ring') throw new TypeError('Expected an any-ring target');
        const context = { ...token(input.context), playerId: bindableText(input.context.playerId, 'player ID'),
            dartSlot: count(input.context.dartSlot, 'dart slot', 0, 2), target: clockTarget(count(input.context.target.segment, 'target', 1, 20)) };
        if (input.input?.kind === 'reported-outcome') {
            checkedFields(input.input, ['kind', 'outcome'], 'Quick observation');
        } else if (input.input?.kind === 'dart') {
            checkedFields(input.input, ['kind', 'source', 'landing'], 'Detailed observation');
            const landing = input.input.landing;
            const fields = landing?.kind === 'number' ? ['kind', 'segment', 'multiplier']
                : landing?.kind === 'bull' ? ['kind', 'multiplier'] : ['kind'];
            checkedFields(landing, fields, 'Detailed landing');
        }
        const observation = validatePracticeObservation(input.input);
        if (!observation) throw new TypeError('Invalid practice attempt');
        const now = timestamp(input.now);
        return { command: { ...input, context, input: observation, now },
            identity: prepareIdentity(input, 'standard-practice', input.kind, [context, observation, now]) };
    }
    if (input?.kind === 'abandon') {
        checkedFields(input, [...common, 'context', 'now'], 'Standard Practice abandon');
        const context = tokenAfterValidation(input.context);
        const now = timestamp(input.now);
        return { command: { ...input, context, now },
            identity: prepareIdentity(input, 'standard-practice', input.kind, [context, now]) };
    }
    if (!input || !['pause', 'resume', 'undo', 'undo-winning', 'done'].includes(input.kind)) throw new TypeError('Unknown Standard Practice command');
    checkedFields(input, [...common, 'context'], 'Standard Practice command');
    const context = tokenAfterValidation(input.context);
    return { command: { ...input, context }, identity: prepareIdentity(input, 'standard-practice', input.kind, [context]) };
}

function tokenAfterValidation(context: PracticeWorkspaceToken) {
    checkedFields(context, ['sessionId', 'inputRevision'], 'Standard Practice context');
    return token(context);
}

function saveAttempt(id: string, attempt: PracticeAttempt) {
    const { input, ordinal, playerId } = attempt;
    const quick = input.kind === 'reported-outcome';
    const landing = quick ? null : input.landing;
    return write(`INSERT INTO practice_attempts (session_id,ordinal,player_id,intended_target,kind,outcome,source,landing_kind,segment,multiplier)
        VALUES (?,?,?,?,?,?,?,?,?,?)`, [id, ordinal, playerId, input.intendedTarget.segment, quick ? 'reported-outcome' : 'detailed',
        quick ? input.outcome : null, quick ? null : input.source, landing?.kind ?? null,
        landing?.kind === 'number' ? landing.segment : null, landing && landing.kind !== 'miss' ? landing.multiplier : null]);
}

export interface WorkspaceState {
    session: PracticeSession;
    token: PracticeWorkspaceToken;
    progress: ClockProgress;
    evidenceRevision: number;
}
interface Plan { writes: GuardedRunRequest[]; next?: VerifiedProgress }

export function planPractice(command: StandardPracticeCommand, workspace: WorkspaceState | null, version: PracticeData['version'],
    validPlayers: number, existing: boolean, order: SqlRow | null): Plan | StandardRejection {
    const inputRevision = command.expectedRevision + 1;
    const current = workspace?.session;
    const progress = workspace?.progress;
    const after = (sessionId: string, nextOrdinal: number, nextProgress: ClockProgress, evidenceRevision: number,
        nextVersion = version): VerifiedProgress =>
        ({ token: { sessionId, inputRevision }, nextOrdinal, progress: nextProgress, evidenceRevision, version: nextVersion });

    if (command.kind === 'start') {
        if (existing) return 'duplicate-session-id';
        if (command.playerIds.length !== validPlayers) return 'player-not-found';
        if (workspace ? !command.replace || !matches(workspace.token, command.replace) : command.replace) return 'stale-input';
        const next = changePractice(current?.status === 'completed'
            ? { version, history: [current], reviewSessionId: current.id }
            : { version, history: [], current },
        { type: 'start', playerIds: command.playerIds, replaceId: command.replace?.sessionId }, { id: command.sessionId, now: command.now });
        if (!next?.current) return 'invalid-state';

        const writes: GuardedRunRequest[] = [];
        if (current && current.status !== 'completed') {
            const allocation = allocateHistoryPosition('standard', order);
            if (!allocation) return 'history-limit';
            writes.push(allocation.advance, write(`UPDATE practice_sessions SET status='abandoned',ended_at=?,history_position=?
                WHERE id=? AND status IN ('active','paused')`, [command.now, allocation.position, current.id]));
        }
        const started = next.current;
        writes.push(write(`INSERT INTO practice_sessions (id,mode,rules_revision,created_at,status,next_ordinal)
            VALUES (?,?,?,?,'active',?)`, [started.id, started.mode, started.rulesRevision, started.createdAt, started.nextOrdinal]));
        for (const [position, id] of started.playerIds.entries()) {
            writes.push(write('INSERT INTO practice_participants VALUES (?,?,?)', [started.id, id, position]));
        }
        writes.push(workspace
            ? write('UPDATE practice_workspace SET session_id=?,input_revision=? WHERE id=1 AND session_id=? AND input_revision=?',
                [started.id, inputRevision, workspace.token.sessionId, workspace.token.inputRevision])
            : write('INSERT INTO practice_workspace VALUES (1,?,?)', [started.id, inputRevision]));
        return { writes, next: after(started.id, started.nextOrdinal, replayVerified(started, version), started.playerIds.length) };
    }
    if (!current || !workspace || !progress || !matches(workspace.token, command.context)) return 'stale-input';
    const id = current.id;
    const evidenceRevision = workspace.evidenceRevision;
    const updateToken = write('UPDATE practice_workspace SET input_revision=? WHERE id=1 AND session_id=? AND input_revision=?',
        [inputRevision, id, workspace.token.inputRevision]);
    const removeWorkspace = (status: 'completed' | 'abandoned') => write(`DELETE FROM practice_workspace WHERE id=1 AND session_id=? AND input_revision=?
        AND EXISTS (SELECT 1 FROM practice_sessions WHERE id=? AND evidence_revision=? AND status=?)`,
        [id, workspace.token.inputRevision, id, evidenceRevision, status]);
    if (command.kind === 'record') {
        if (current.status !== 'active') return 'invalid-state';
        const turn = clockTurn(current, progress);
        const { context } = command;
        if (!turn || context.playerId !== turn.playerId || context.dartSlot !== turn.dartSlot || context.target.segment !== turn.target.segment) {
            return 'stale-input';
        }
        const applied = advancePracticeAttempt(current, progress, turn, command.input);
        if (!applied) return 'invalid-attempt';
        if (evidenceRevision === Number.MAX_SAFE_INTEGER) return 'evidence-limit';
        const writes = [saveAttempt(id, applied.attempt)];
        if (version === 1 && applied.attempt.input.kind === 'reported-outcome') {
            writes.push(write('UPDATE practice_format SET payload_version=2 WHERE id=1 AND payload_version=1', []));
        }
        const nextOrdinal = applied.attempt.ordinal + 1;
        const winner = applied.progress.winnerPlayerId;
        const allocation = winner ? allocateHistoryPosition('standard', order) : null;
        if (winner && !allocation) return 'history-limit';
        if (allocation) writes.push(allocation.advance);
        writes.push(allocation
            ? write(`UPDATE practice_sessions SET status='completed',ended_at=?,winner_player_id=?,history_position=?,next_ordinal=?
                WHERE id=? AND status='active' AND next_ordinal=?`, [command.now, winner ?? null, allocation.position, nextOrdinal, id, current.nextOrdinal])
            : write("UPDATE practice_sessions SET next_ordinal=? WHERE id=? AND status='active' AND next_ordinal=? AND evidence_revision=?",
                [nextOrdinal, id, current.nextOrdinal, evidenceRevision + 1]), updateToken);
        return { writes, next: after(id, nextOrdinal, applied.progress, evidenceRevision + 1,
            applied.attempt.input.kind === 'reported-outcome' ? 2 : version) };
    }
    const data: PracticeData = current.status === 'completed' ? { version, history: [current], reviewSessionId: id }
        : { version, history: [], current };
    const updated = changePractice(data, { type: command.kind, sessionId: id },
        { id, now: command.kind === 'abandon' ? command.now : current.createdAt });
    if (!updated) return 'invalid-state';
    switch (command.kind) {
        case 'done': return { writes: [removeWorkspace('completed')] };
        case 'abandon': {
            const allocation = allocateHistoryPosition('standard', order);
            if (!allocation) return 'history-limit';
            return { writes: [
                allocation.advance,
                write(`UPDATE practice_sessions SET status='abandoned',ended_at=?,history_position=?
                    WHERE id=? AND status IN ('active','paused')`, [command.now, allocation.position, id]),
                removeWorkspace('abandoned'),
            ] };
        }
        case 'resume': case 'pause': return { writes: [
            write('UPDATE practice_sessions SET status=? WHERE id=? AND status=? AND evidence_revision=?', [updated.current!.status, id, current.status, evidenceRevision]),
            updateToken,
        ], next: after(id, current.nextOrdinal, progress, evidenceRevision) };
        case 'undo': case 'undo-winning': {
            if (evidenceRevision === Number.MAX_SAFE_INTEGER) return 'evidence-limit';
            const shortened = updated.current!;
            const final = current.attempts[current.attempts.length - 1];
            const writes = [write(`DELETE FROM practice_attempts WHERE session_id=? AND ordinal=?
                AND EXISTS (SELECT 1 FROM practice_sessions WHERE id=? AND evidence_revision=? AND status=?)`, [id, final.ordinal, id, evidenceRevision, current.status])];
            if (command.kind === 'undo-winning') {
                writes.push(write(`UPDATE practice_sessions SET status='active',ended_at=NULL,winner_player_id=NULL,history_position=NULL
                    WHERE id=? AND status='completed'`, [id]));
            }
            writes.push(updateToken);
            return { writes, next: after(id, shortened.nextOrdinal, replayVerified(shortened, version), evidenceRevision + 1) };
        }
    }
}

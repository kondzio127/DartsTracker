
import { clockTurn } from '../../engine/practiceAroundTheClock';
import type { PracticeSession, PracticeData } from '../../types/practice';
import type { SqlRow } from '../databaseOwner';
import {
    bindableText, commandFailure, readRevision, revisionNumber,
    type PreparedIdentity, type CommandAuthority,
} from './commandProtocol';
import { reservedHistoryRoot } from './historicalMembership';
import { historyPosition } from './historyOrder';
import { count, matchingPlayers, text, type PracticeWriteResult } from './practiceSql';
import { planPractice, preparePractice, type StandardPracticeCommand, type StandardRejection, type WorkspaceState } from './standardPracticeCommands';
import {
    groupRows, replayVerified, sessionRecord, workspaceReads,
    type StandardPracticeRestoration, type StandardPracticeSnapshot, type VerifiedProgress,
} from './standardPracticeRecords';

export type { StandardPracticeCommand, StandardRejection } from './standardPracticeCommands';
export type { StandardPracticeSnapshot, StandardPracticeRestoration, PracticeWorkspaceToken, PracticeScoringContext } from './standardPracticeRecords';

type Result = PracticeWriteResult<StandardPracticeSnapshot, StandardRejection>;

export interface StandardPracticeRepository {
    listHistory(): Promise<PracticeSession[]>;
    findSession(sessionId: string): Promise<PracticeSession | null>;
    snapshot(): Promise<StandardPracticeSnapshot>;
    restoreWorkspace(): Promise<StandardPracticeRestoration>;
    execute(command: StandardPracticeCommand): Promise<Result>;
    recover(command: StandardPracticeCommand, sealed?: boolean): Promise<Result>;
}

export function payloadVersion(row: SqlRow | null): PracticeData['version'] {
    const version = row?.payload_version;
    if (version !== 1 && version !== 2) throw new Error('Invalid practice payload version');
    return version;
}

export function decodeStandardWorkspace(revision: number, version: PracticeData['version'], head: SqlRow | null,
    members: SqlRow[], attempts: SqlRow[], prior?: VerifiedProgress): WorkspaceState | null {
    if (!head) return null;
    const session = sessionRecord(head, members, attempts);
    const token = { sessionId: session.id, inputRevision: count(head.input_revision, 'input revision', 1, revision) };
    const evidenceRevision = count(head.evidence_revision, 'evidence revision');
    if (session.status === 'abandoned') throw new Error('Abandoned sessions cannot own a workspace');
    if (prior?.token.inputRevision === token.inputRevision && prior.token.sessionId === token.sessionId
        && prior.evidenceRevision === evidenceRevision && prior.version === version) {
        if (prior.nextOrdinal !== session.nextOrdinal
            || prior.progress.winnerPlayerId !== (session.status === 'completed' ? session.winnerPlayerId : undefined)) {
            throw new Error('Practice workspace no longer matches its verified progress');
        }
        return { session, token, progress: prior.progress, evidenceRevision };
    }
    return { session, token, progress: replayVerified(session, version), evidenceRevision };
}

export function standardView(revision: number, version: PracticeData['version'], state: WorkspaceState | null): StandardPracticeSnapshot {
    if (!state) return { revision, version, workspace: null };
    const { attempts: _attempts, ...session } = state.session;
    // Consumers cannot mutate the private replay memo through a published projection.
    const progress = { ...state.progress, completedTargets: { ...state.progress.completedTargets } };
    const turn = session.status === 'active' ? clockTurn(session, progress) : undefined;
    const input = turn && { ...state.token, ...turn };
    return { revision, version, workspace: { token: state.token, session, progress, input } };
}

export function createStandardPracticeRepository(authority: CommandAuthority): StandardPracticeRepository {
    const { database } = authority;
    // This holds only the last verified progress, never the attempt history.
    // A changed workspace token or evidence revision forces replay from the same read batch.
    let memo: VerifiedProgress | undefined;
    function remember(state: WorkspaceState | null, version: PracticeData['version']) {
        if (state && (!memo || state.token.inputRevision >= memo.token.inputRevision)) {
            memo = { token: { ...state.token }, nextOrdinal: state.session.nextOrdinal, progress: state.progress,
                evidenceRevision: state.evidenceRevision, version };
        }
    }

    async function reconcile(identity: PreparedIdentity, acknowledged: boolean, cause?: unknown, candidate?: VerifiedProgress): Promise<Result> {
        const prior = candidate ?? memo;
        try {
            const plannedAt = await authority.captureContinuity();
            const [row, authorityRow, receipts, format, head, members, attempts] = await database.transaction([
                ...authority.reads(identity), ...workspaceReads(prior),
            ]);
            const revision = revisionNumber(row);
            const receipt = authority.observe(identity, revision, authorityRow, receipts, acknowledged);
            if (receipt?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (receipt && receipt.status !== 'committed') return receipt;
            // A candidate is usable only after its matching receipt is verified.
            const version = payloadVersion(format);
            const state = decodeStandardWorkspace(revision, version, head, members, attempts, prior);
            remember(state, version);
            if (receipt) return { ...receipt, snapshot: standardView(revision, version, state) };
            return { status: 'retryable', revision, cause };
        } catch (error) { return commandFailure(error); }
    }

    async function readCurrent(full: boolean) {
        const prior = full ? undefined : memo;
        const [row, format, head, members, attempts] = await database.transaction([readRevision, ...workspaceReads(prior)]);
        const revision = revisionNumber(row);
        const version = payloadVersion(format);
        const state = decodeStandardWorkspace(revision, version, head, members, attempts, prior);
        remember(state, version);
        return { snapshot: standardView(revision, version, state), state };
    }

    async function process(input: StandardPracticeCommand, recoverOnly = false, sealed = false): Promise<Result> {
        const { identity, command } = preparePractice(input);
        const prior = recoverOnly || command.kind === 'undo' || command.kind === 'undo-winning' ? undefined : memo;
        let plan;
        let plannedAt;
        try {
            plannedAt = await authority.captureContinuity();
            const [row, authorityRow, receipts, format, head, members, attempts, order, ...extras] = await database.transaction([
                ...authority.reads(identity), ...workspaceReads(prior), historyPosition('standard'),
                ...(command.kind === 'start' ? [matchingPlayers(command.playerIds, true), {
                    kind: 'all', sql: 'SELECT id FROM practice_sessions WHERE id=?', params: [command.sessionId],
                } as const, reservedHistoryRoot('practice_sessions', command.sessionId, authority.epoch !== undefined)] : []),
            ]);
            const revision = revisionNumber(row);
            const receipt = authority.observe(identity, revision, authorityRow, receipts, sealed);
            if (receipt?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (receipt && receipt.status !== 'committed') return receipt;
            const version = payloadVersion(format);
            const state = decodeStandardWorkspace(revision, version, head, members, attempts, prior);
            remember(state, version);
            if (receipt) return { ...receipt, snapshot: standardView(revision, version, state) };
            plan = planPractice(command, state, version, Array.isArray(extras[0]) ? extras[0].length : 0,
                (Array.isArray(extras[1]) && extras[1].length > 0) || !!extras[2], order);
            if (typeof plan === 'string') return { status: 'rejected', reason: plan };
        } catch (error) { return commandFailure(error); }
        if (recoverOnly) return { status: 'retryable', revision: identity.expectedRevision };
        try { await authority.commit(identity, plan.writes, plannedAt); }
        catch (error) {
            const failure = commandFailure(error);
            if (failure.status === 'quarantined') return failure;
            return reconcile(identity, false, error, plan.next);
        }
        return reconcile(identity, true, undefined, plan.next);
    }


    return {
        async listHistory() {
            const archived = 'SELECT id FROM practice_sessions WHERE history_position IS NOT NULL';
            const [sessions, members, attempts] = await database.transaction([
                { kind: 'all', sql: 'SELECT * FROM practice_sessions WHERE history_position IS NOT NULL ORDER BY history_position' },
                { kind: 'all', sql: 'SELECT * FROM practice_participants WHERE session_id IN (' + archived + ') ORDER BY session_id,position' },
                { kind: 'all', sql: 'SELECT * FROM practice_attempts WHERE session_id IN (' + archived + ') ORDER BY session_id,ordinal' },
            ]);
            const bySession = groupRows(members);
            const observations = groupRows(attempts);
            return sessions.map(row => {
                const id = text(row, 'id');
                return sessionRecord(row, bySession.get(id) ?? [], observations.get(id) ?? []);
            });
        },
        async findSession(sessionId) {
            const id = bindableText(sessionId, 'session ID');
            const [row, members, attempts] = await database.transaction([
                { kind: 'first', sql: 'SELECT * FROM practice_sessions WHERE id=?', params: [id] },
                { kind: 'all', sql: 'SELECT * FROM practice_participants WHERE session_id=? ORDER BY position', params: [id] },
                { kind: 'all', sql: 'SELECT * FROM practice_attempts WHERE session_id=? ORDER BY ordinal', params: [id] },
            ]);
            return row ? sessionRecord(row, members, attempts) : null;
        },
        async snapshot() { return (await readCurrent(false)).snapshot; },
        async restoreWorkspace() {
            const { snapshot, state } = await readCurrent(true);
            return { ...snapshot, ...(state?.session.status === 'completed' ? { review: state.session }
                : state ? { current: state.session } : {}) };
        },
        execute: input => process(input),
        recover(input, sealed = false) {
            if (authority.epoch !== undefined) return process(input, true, sealed);
            return reconcile(preparePractice(input).identity, sealed);
        },
    };
}

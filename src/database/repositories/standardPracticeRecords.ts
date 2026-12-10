
import { replayClock, validatePracticeObservation } from '../../engine/practiceAroundTheClock';
import { clockTarget, type ClockProgress, type PracticeAttempt, type PracticeData, type PracticeSession } from '../../types/practice';
import type { SqlRow } from '../databaseOwner';
import { count, text, timestamp } from './practiceSql';

type WithoutAttempts<T> = T extends PracticeSession ? Omit<T, 'attempts'> : never;
export type PracticeSessionSummary = WithoutAttempts<PracticeSession>;

export interface PracticeWorkspaceToken {
    readonly sessionId: string;
    readonly inputRevision: number;
}

export interface PracticeScoringContext extends PracticeWorkspaceToken {
    readonly playerId: string;
    readonly dartSlot: number;
    readonly target: ReturnType<typeof clockTarget>;
}

export interface StandardPracticeSnapshot {
    revision: number;
    version: PracticeData['version'];
    workspace: {
        token: PracticeWorkspaceToken;
        session: PracticeSessionSummary;
        progress: ClockProgress;
        input?: PracticeScoringContext;
    } | null;
}

export interface StandardPracticeRestoration extends StandardPracticeSnapshot {
    current?: PracticeSession;
    review?: PracticeSession;
}

export interface VerifiedProgress {
    token: PracticeWorkspaceToken;
    nextOrdinal: number;
    evidenceRevision: number;
    version: PracticeData['version'];
    progress: ClockProgress;
}

export const standardHeadReads = [
    { kind: 'first', sql: 'SELECT payload_version FROM practice_format WHERE id=1' },
    { kind: 'first', sql: `SELECT s.*,w.input_revision FROM practice_workspace w
        LEFT JOIN practice_sessions s ON s.id=w.session_id WHERE w.id=1` },
    { kind: 'all', sql: `SELECT p.* FROM practice_workspace w JOIN practice_participants p ON p.session_id=w.session_id
        WHERE w.id=1 ORDER BY position` },
] as const;

export function workspaceReads(prior?: VerifiedProgress) {
    const condition = prior ? ' AND (w.session_id<>? OR w.input_revision<>? OR s.evidence_revision<>? OR (SELECT payload_version FROM practice_format WHERE id=1)<>?)' : '';
    return [
        ...standardHeadReads,
        { kind: 'all', sql: `SELECT a.* FROM practice_workspace w JOIN practice_sessions s ON s.id=w.session_id
            JOIN practice_attempts a ON a.session_id=w.session_id
            WHERE w.id=1` + condition + ' ORDER BY a.ordinal',
            params: prior ? [prior.token.sessionId, prior.token.inputRevision, prior.evidenceRevision, prior.version] : [] },
    ] as const;
}

export function attemptRecord(row: SqlRow): PracticeAttempt {
    const kind = row.kind;
    const landing = row.landing_kind === 'miss' ? { kind: 'miss' }
        : row.landing_kind === 'bull' ? { kind: 'bull', multiplier: row.multiplier }
            : { kind: row.landing_kind, segment: row.segment, multiplier: row.multiplier };
    const input = validatePracticeObservation(kind === 'reported-outcome' ? { kind, outcome: row.outcome }
        : kind === 'detailed' ? { kind: 'dart', source: row.source, landing } : undefined);
    if (!input) throw new Error('Invalid stored practice attempt');
    return { ordinal: count(row.ordinal, 'attempt ordinal', 1), playerId: text(row, 'player_id'),
        input: { ...input, intendedTarget: clockTarget(count(row.intended_target, 'intended target', 1, 20)) } };
}

export function sessionRecord(row: SqlRow, members: SqlRow[], rows: SqlRow[]): PracticeSession {
    const ids = members.map((member, index) => {
        if (member.position !== index) throw new Error('Missing practice participant position');
        return text(member, 'player_id');
    });
    if (ids.length < 1 || ids.length > 4 || ids.includes('') || row.mode !== 'around-the-clock' || row.rules_revision !== 1) {
        throw new Error('Invalid stored practice session');
    }
    const base = { id: text(row, 'id'), playerIds: ids, mode: row.mode, rulesRevision: row.rules_revision,
        createdAt: timestamp(row.created_at), nextOrdinal: count(row.next_ordinal, 'next ordinal', 1),
        attempts: rows.map(attemptRecord) } as const;
    switch (row.status) {
        case 'active': case 'paused': return { ...base, status: row.status };
        case 'abandoned': return { ...base, status: row.status, endedAt: timestamp(row.ended_at) };
        case 'completed': return { ...base, status: row.status, endedAt: timestamp(row.ended_at), winnerPlayerId: text(row, 'winner_player_id') };
        default: throw new Error('Invalid stored practice status');
    }
}

export function replayVerified(session: PracticeSession, version: PracticeData['version']): ClockProgress {
    if (version === 1 && session.attempts.some(attempt => attempt.input.kind === 'reported-outcome')) {
        throw new Error('A reported attempt requires payload version 2');
    }
    const replay = replayClock(session);
    if (!replay.complete) throw new Error('Standard Practice workspace does not replay');
    return replay.progress;
}

export function groupRows(rows: SqlRow[]) {
    const result = new Map<string, SqlRow[]>();
    for (const row of rows) {
        const id = text(row, 'session_id');
        const group = result.get(id) ?? [];
        group.push(row);
        result.set(id, group);
    }
    return result;
}

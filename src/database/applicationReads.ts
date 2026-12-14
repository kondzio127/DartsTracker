
import type { Player, Match, AroundTheClockSession } from '../types/domain';
import type { PracticeData, PracticeSession } from '../types/practice';
import type { SqlRow } from './databaseOwner';
import { bindableText, readRevision, revisionNumber, type CommandAuthority, type RepositoryDatabase } from './repositories/commandProtocol';
import { orderedPlayers, readPlayers } from './repositories/playerRepository';
import { classicHistoryReads, decodeClassicHistory } from './repositories/classicRepository';
import { classicPlayReads, decodeClassicWorkspace, reverseClassicFrame, undoLimit, type ClassicWorkspace } from './repositories/classicWorkspace';
import { activeHistoryReads, activeReads, decodeActive, legRecord, legWins, matchSummary, visitsByLeg, text,
    restoreX01, type X01ActiveSnapshot, type X01Restoration } from './repositories/x01Records';
import { decodeStandardWorkspace, payloadVersion, standardView } from './repositories/standardPracticeRepository';
import { groupRows, sessionRecord, standardHeadReads, workspaceReads,
    type PracticeSessionSummary, type PracticeWorkspaceToken, type StandardPracticeRestoration } from './repositories/standardPracticeRecords';
import { certifiedBaseline, importedAuthorityRead, type CertifiedImport } from './repositories/authorityState';
import { createHistoricalReads } from './repositories/historicalMembership';
import { count } from './repositories/practiceSql';

export interface OperationalRead {
    revision: number;
    players: Player[];
    x01: X01ActiveSnapshot | null;
    classic: ClassicWorkspace | null;
    practice: {
        version: PracticeData['version'];
        workspace: { token: PracticeWorkspaceToken; session: PracticeSessionSummary } | null;
    };
}
export interface ApplicationRestoration extends OperationalRead {
    activeX01: X01Restoration['active'];
    activePractice: StandardPracticeRestoration;
}
export interface ApplicationHistory {
    matches: Match[];
    classicSessions: AroundTheClockSession[];
    practiceSessions: PracticeSession[];
}
export type HistoryRequest = { domain: 'x01' | 'standard-practice'; id?: string } | { domain: 'classic' };
export type HistoryRead = { revision: number; request: HistoryRequest } & (
    | { domain: 'x01'; rows: Match[] }
    | { domain: 'classic'; rows: AroundTheClockSession[] }
    | { domain: 'standard-practice'; rows: PracticeSession[] }
);

function x01HistoryReads(id?: string) {
    const match = id === undefined ? null : bindableText(id, 'Match ID');
    const key = (column: string) => match === null ? '' : ' WHERE ' + column + '=?';
    const params = match === null ? [] : [match];
    const archived = ' FROM x01_legs WHERE winner_player_id IS NOT NULL';
    const select = ' FROM x01_legs l WHERE l.match_id=r.match_id AND l.id=r.leg_id AND l.winner_player_id IS NOT NULL';
    return [
        { kind: 'all', sql: 'SELECT * FROM x01_matches' + key('id') + ' ORDER BY created_at DESC,id', params },
        { kind: 'all', sql: 'SELECT * FROM x01_match_players' + key('match_id') + ' ORDER BY match_id,position', params },
        { kind: 'all', sql: 'SELECT *' + archived + (match === null ? '' : ' AND match_id=?') + ' ORDER BY match_id,sequence', params },
        { kind: 'all', sql: 'SELECT r.* FROM x01_visits r WHERE EXISTS (SELECT 1' + select + ')'
            + (match === null ? '' : ' AND r.match_id=?') + ' ORDER BY r.match_id,r.leg_id,r.sequence', params },
        { kind: 'all', sql: 'SELECT r.* FROM x01_visit_darts r WHERE EXISTS (SELECT 1' + select + ')'
            + (match === null ? '' : ' AND r.match_id=?') + ' ORDER BY r.match_id,r.leg_id,r.visit_id,r.position', params },
    ] as const;
}

function practiceHistoryReads(id?: string) {
    const filter = id === undefined ? '' : ' AND id=?';
    const params = id === undefined ? [] : [bindableText(id, 'Practice session ID')];
    const archived = ' FROM practice_sessions WHERE history_position IS NOT NULL' + filter;
    return [
        { kind: 'all', sql: 'SELECT *' + archived + ' ORDER BY history_position', params },
        { kind: 'all', sql: 'SELECT * FROM practice_participants WHERE session_id IN (SELECT id' + archived + ') ORDER BY session_id,position', params },
        { kind: 'all', sql: 'SELECT * FROM practice_attempts WHERE session_id IN (SELECT id' + archived + ') ORDER BY session_id,ordinal', params },
    ] as const;
}

function x01History(rows: SqlRow[], members: SqlRow[], legRows: SqlRow[], visits: SqlRow[], darts: SqlRow[]): Match[] {
    const byMatch = [members, legRows, visits, darts].map(rows => {
        const groups = new Map<string, SqlRow[]>();
        for (const row of rows) {
            const id = text(row, 'match_id');
            const group = groups.get(id) ?? [];
            group.push(row);
            groups.set(id, group);
        }
        return groups;
    });
    return rows.map(row => {
        const id = text(row, 'id');
        const [participants, legs, observations, slots] = byMatch.map(group => group.get(id) ?? []);
        const playerIds = participants.map(row => text(row, 'player_id'));
        const tuples = visitsByLeg(observations, slots);
        const decoded = legs.map(row => legRecord(row, tuples.get(text(row, 'id'))?.map(item => item.visit) ?? []));
        return { ...matchSummary(row, playerIds), legs: decoded, legWinsByPlayer: legWins(playerIds, decoded) };
    });
}

function standardHistory(sessions: SqlRow[], members: SqlRow[], attempts: SqlRow[]) {
    const bySession = groupRows(members);
    const observations = groupRows(attempts);
    return sessions.map(row => {
        const id = text(row, 'id');
        return sessionRecord(row, bySession.get(id) ?? [], observations.get(id) ?? []);
    });
}

const coreReads = [
    readRevision, readPlayers, ...activeReads, ...classicPlayReads, ...standardHeadReads,
] as const;
const openHistoryReads = [...activeHistoryReads, workspaceReads()[3]] as const;
const bootstrapReads = [
    { kind: 'all', sql: 'SELECT * FROM classic_undo ORDER BY input_revision DESC LIMIT 501' },
    { kind: 'first', sql: 'SELECT 1 FROM command_receipts LIMIT 1' },
    { kind: 'first', sql: `SELECT count(*) AS covered_lanes FROM game_history_order
        WHERE (domain='classic' AND last_position >= COALESCE((SELECT max(history_position) FROM classic_sessions),0))
        OR (domain='standard' AND last_position >= COALESCE((SELECT max(history_position) FROM practice_sessions),0))` },
] as const;
const allHistoryReads = [...x01HistoryReads(), ...classicHistoryReads, ...practiceHistoryReads()] as const;

export function createApplicationReads(database: RepositoryDatabase, authority?: CommandAuthority) {
    const noAuthority = { kind: 'first', sql: 'SELECT NULL WHERE 0' } as const;
    async function load(mode: 'bounded' | 'restore' | 'all', bootstrap?: { playableFrames: number } & (
        { manifest: CertifiedImport } | { privateStage: true; baseline: number })) {
        const checkAuthority = (mode !== 'bounded' || authority?.checksAllReads) && authority;
        const plannedAt = checkAuthority && !bootstrap ? await checkAuthority.captureContinuity() : undefined;
        const [authorityRow, revisionRow, players, xHead, xMembers, xScores, xDarts, xLegs, cHead, cMembers, cUndo, cResults, format, sHead, sMembers, ...extra] =
            await database.transaction([
                bootstrap ? importedAuthorityRead : checkAuthority ? checkAuthority.read : noAuthority,
                ...coreReads, ...(mode === 'bounded' ? [] : openHistoryReads), ...(mode === 'all' ? allHistoryReads : []), ...(bootstrap ? bootstrapReads : []),
            ]);
        const revision = revisionNumber(revisionRow);
        if (checkAuthority && !bootstrap) checkAuthority.inspect(revision, authorityRow);
        const x01 = decodeActive(xHead, xMembers, xScores, xDarts, xLegs);
        if (x01 && x01.view.context.inputRevision > revision) throw new Error('X01 workspace revision exceeds game revision');
        const classic = decodeClassicWorkspace(revision, cHead, cMembers, cUndo, cResults).workspace;
        const version = payloadVersion(format);
        const summarySession = sHead && sessionRecord(sHead, sMembers, []);
        if (summarySession?.status === 'abandoned') throw new Error('Abandoned session owns a Practice workspace');
        const practice: OperationalRead['practice'] = { version, workspace: summarySession && sHead
            ? { session: omitAttempts(summarySession), token: { sessionId: summarySession.id,
                inputRevision: count(sHead.input_revision, 'input revision', 1, revision) } }
            : null };
        const operational: OperationalRead = { revision, players: orderedPlayers(players), x01: x01?.view ?? null, classic, practice };
        if (mode === 'bounded') {
            if (checkAuthority) await checkAuthority.checkReady(revision, plannedAt);
            return { operational };
        }
        const rows = (result: typeof extra[number]) => {
            if (!Array.isArray(result)) throw new Error('Missing history read result');
            return result;
        };
        const [openVisits, openDarts, openAttempts] = extra.slice(0, openHistoryReads.length).map(rows);
        const standard = decodeStandardWorkspace(revision, version, sHead, sMembers, openAttempts);
        const restoration: ApplicationRestoration = { ...operational, activeX01: restoreX01(x01, openVisits, openDarts),
            activePractice: { ...standardView(revision, version, standard),
                ...(standard?.session.status === 'completed' ? { review: standard.session } : standard ? { current: standard.session } : {}) } };
        if (bootstrap) {
            let floor: number;
            if ('privateStage' in bootstrap) {
                if (authorityRow?.user_version !== 5 || authorityRow.has_archive !== 1 || authorityRow.manifest_count !== 0 ||
                    authorityRow.phase !== null) throw new Error('Invalid private bootstrap authority');
                floor = bootstrap.baseline;
            } else {
                if (authorityRow?.phase !== 'prepared' && authorityRow?.phase !== 'active') throw new Error('Missing bootstrap authority');
                floor = certifiedBaseline(bootstrap.manifest, authorityRow, revision);
            }
            const d = count(bootstrap.playableFrames, 'verified Classic frame count', 0, undoLimit);
            const [frames, receipt, lanes] = extra.slice(openHistoryReads.length);
            if (floor !== Math.max(1, d) || revision !== floor || receipt !== null || Array.isArray(lanes) || lanes?.covered_lanes !== 2
                || !Array.isArray(frames) || frames.length !== d) throw new Error('Invalid historical bootstrap horizon');
            const tokens = [x01?.view.context.inputRevision, classic?.context.inputRevision, standard?.token.inputRevision];
            if (tokens.some(token => token !== undefined && token !== floor)) throw new Error('Invalid historical bootstrap token');
            let workspace = classic;
            for (const [index, frame] of frames.entries()) {
                if (!workspace || frame.input_revision !== floor - index) throw new Error('Invalid historical Classic frame key');
                workspace = reverseClassicFrame(workspace, frame);
            }
            return { operational, restoration, bootstrap: { baseline: floor, floor, playableFrames: d } };
        }
        if (checkAuthority) await checkAuthority.checkReady(revision, plannedAt);
        if (mode !== 'all') return { operational, restoration };
        const [matches, matchPlayers, legs, visits, darts, classicSessions, results, practiceSessions, practicePlayers, attempts] =
            extra.slice(openHistoryReads.length).map(rows);
        const history: ApplicationHistory = {
            matches: x01History(matches, matchPlayers, legs, visits, darts),
            classicSessions: decodeClassicHistory(classicSessions, results),
            practiceSessions: standardHistory(practiceSessions, practicePlayers, attempts),
        };
        return { operational, restoration, history };
    }
    return {
        ...createHistoricalReads(database),
        async verifyHistoricalBootstrap(manifest: CertifiedImport, independentlyVerifiedClassicFrames: number) {
            return (await load('restore', { manifest, playableFrames: independentlyVerifiedClassicFrames })).bootstrap!;
        },
        async inspectPrivateHistoricalBootstrap(baseline: number, playableFrames: number) {
            return (await load('restore', { privateStage: true, baseline, playableFrames })).bootstrap!;
        },
        async readOperational(): Promise<OperationalRead> { return (await load('bounded')).operational; },
        async restore(): Promise<ApplicationRestoration> { return (await load('restore')).restoration!; },
        async readAll(): Promise<ApplicationRestoration & ApplicationHistory> {
            const { restoration, history } = await load('all');
            return { ...restoration!, ...history! };
        },
        async readHistory(input: HistoryRequest): Promise<HistoryRead> {
            const checkAuthority = authority?.checksAllReads ? authority : undefined;
            const plannedAt = await checkAuthority?.captureContinuity();
            const prefix = [checkAuthority?.read ?? noAuthority, readRevision] as const;
            async function checkedRevision(scope: SqlRow | null, row: SqlRow | null) {
                const revision = revisionNumber(row);
                if (checkAuthority) {
                    checkAuthority.inspect(revision, scope);
                    await checkAuthority.checkReady(revision, plannedAt);
                }
                return revision;
            }
            if (input.domain === 'classic') {
                const [scope, revision, sessions, rows] = await database.transaction([...prefix, ...classicHistoryReads]);
                return { domain: 'classic', request: { domain: 'classic' }, revision: await checkedRevision(scope, revision), rows: decodeClassicHistory(sessions, rows) };
            }
            const request = { domain: input.domain, id: input.id };
            if (request.domain === 'x01') {
                const [scope, revision, matches, players, legs, visits, darts] = await database.transaction([...prefix, ...x01HistoryReads(request.id)]);
                return { domain: 'x01', request, revision: await checkedRevision(scope, revision), rows: x01History(matches, players, legs, visits, darts) };
            }
            if (request.domain !== 'standard-practice') throw new TypeError('Unknown history domain');
            const [scope, revision, sessions, members, attempts] = await database.transaction([...prefix, ...practiceHistoryReads(request.id)]);
            return { domain: 'standard-practice', request, revision: await checkedRevision(scope, revision), rows: standardHistory(sessions, members, attempts) };
        },
    };
}

function omitAttempts(session: PracticeSession): PracticeSessionSummary {
    const { attempts: _attempts, ...summary } = session;
    return summary;
}

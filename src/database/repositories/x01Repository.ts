
import { canonicalReceipt } from './canonicalReceipt';
import type { AllRequest, SqlRow } from '../databaseOwner';
import type { Leg, Match } from '../../types/domain';
import type { ValidationError } from '../../types/scoring';
import { validateDetailedDartInput } from '../../engine/scoringValidation';
import {
    bindableText, checkedFields, commandFailure, prepareIdentity, readRevision,
    requiredText, revisionNumber, type PreparedIdentity, type CommandAuthority, type CommandFailure,
} from './commandProtocol';
import {
    activeHistoryReads, activeReads, dartRecord, decodeActive, integer, restoreX01, latestDartsRead, latestSequenceRead, latestVisitRead,
    legRecord, legWins, matchSummary, text, visitRecord, visitsByLeg,
    type X01DartRecord, type X01InputContext, type X01MatchSummary, type X01Restoration, type X01Snapshot, type X01VisitRecord,
} from './x01Records';
import { reservedHistoryRoot } from './historicalMembership';
import { planX01, type X01Command, type X01Rejection } from './x01Writes';

export type { X01Command, X01Rejection } from './x01Writes';
export type { X01DartRecord, X01InputContext, X01MatchSummary, X01Restoration, X01Snapshot, X01VisitRecord } from './x01Records';

export type X01CommandResult =
    | { status: 'committed'; committedRevision: number; snapshot: X01Snapshot }
    | { status: 'retryable'; revision: number; cause?: unknown }
    | { status: 'stale'; revision: number }
    | { status: 'conflict' }
    | { status: 'rejected'; reason: X01Rejection; error?: ValidationError }
    | CommandFailure;

export interface X01Repository {
    listMatches(): Promise<X01MatchSummary[]>;
    findMatch(matchId: string): Promise<Match | null>;
    findLeg(matchId: string, legId: string): Promise<Leg | null>;
    readVisits(matchId: string, legId: string): Promise<X01VisitRecord[]>;
    readDarts(matchId: string, legId: string, visitId: string): Promise<X01DartRecord[]>;
    snapshot(): Promise<X01Snapshot>;
    restoreActive(): Promise<X01Restoration>;
    execute(command: X01Command): Promise<X01CommandResult>;
    recover(command: X01Command, sealed?: boolean): Promise<X01CommandResult>;
}

type Prepared = { command: X01Command; identity: PreparedIdentity };
const baseFields = ['kind', 'commandId', 'expectedRevision', 'authorityEpoch'];

function positiveInteger(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new TypeError(field + ' must be a positive safe integer');
    return value;
}
function normalizedContext(context: X01InputContext): X01InputContext {
    checkedFields(context, ['matchId', 'legId', 'playerId', 'inputRevision'], 'X01 input context');
    return { matchId: requiredText(context.matchId, 'Match ID'), legId: requiredText(context.legId, 'Leg ID'),
        playerId: bindableText(context.playerId, 'Player ID'), inputRevision: positiveInteger(context.inputRevision, 'Input revision') };
}

export function prepareX01Command(command: X01Command): Prepared | { status: 'rejected'; reason: 'invalid-dart'; error: ValidationError } {
    if (!command || typeof command !== 'object') throw new TypeError('Expected an X01 command');
    const { kind } = command;
    const finish = (normalized: X01Command, content: readonly unknown[]): Prepared =>
        ({ command: normalized, identity: prepareIdentity(normalized, 'x01', kind, content) });
    if (kind === 'start-match') {
        checkedFields(command, [...baseFields, 'matchId', 'legId', 'now', 'config'], 'Start match command');
        checkedFields(command.config, ['startScore', 'bestOfLegs', 'visitCompletionPolicy', 'playerIds'], 'X01 match config');
        const { config } = command;
        if (!Array.isArray(config.playerIds) || config.playerIds.length === 0) throw new TypeError('Select at least one player');
        const playerIds = Array.from(config.playerIds, id => bindableText(id, 'Player ID'));
        if (playerIds.includes('')) throw new TypeError('Active X01 requires nonempty participant IDs');
        if (new Set(playerIds).size !== playerIds.length) throw new TypeError('Match participants must be distinct');
        const policy = config.visitCompletionPolicy === undefined ? 'automatic' : config.visitCompletionPolicy;
        if (policy !== 'automatic' && policy !== 'manual') throw new TypeError('Invalid X01 completion policy');
        const matchId = requiredText(command.matchId, 'Match ID');
        const legId = requiredText(command.legId, 'Leg ID');
        const now = requiredText(command.now, 'Timestamp');
        const startScore = positiveInteger(config.startScore, 'Start score');
        if (startScore < 2) throw new TypeError('Start score must be at least 2');
        const bestOfLegs = positiveInteger(config.bestOfLegs === undefined ? 1 : config.bestOfLegs, 'Best of legs');
        return finish({ ...command, matchId, legId, now, config: { playerIds, startScore, bestOfLegs, visitCompletionPolicy: policy } },
            [matchId, legId, now, playerIds, startScore, bestOfLegs, policy]);
    }
    if (kind === 'undo-checkout') {
        checkedFields(command, [...baseFields, 'matchId', 'legId', 'visitId', 'final'], 'Undo checkout');
        const matchId = requiredText(command.matchId, 'Match ID');
        const legId = requiredText(command.legId, 'Leg ID');
        const visitId = requiredText(command.visitId, 'Visit ID');
        if (typeof command.final !== 'boolean') throw new TypeError('Expected a checkout boundary');
        return finish({ ...command, matchId, legId, visitId }, [matchId, legId, visitId, command.final]);
    }
    if (kind === 'delete-match') {
        checkedFields(command, [...baseFields, 'matchId'], 'Delete match command');
        const matchId = bindableText(command.matchId, 'Match ID');
        return finish({ ...command, matchId }, [matchId]);
    }
    if (kind === 'abandon-match') {
        checkedFields(command, [...baseFields, 'context', 'now'], 'Abandon match command');
        const context = normalizedContext(command.context);
        const now = requiredText(command.now, 'Timestamp');
        return finish({ ...command, context, now }, [context, now]);
    }
    if (kind === 'record-visit') {
        checkedFields(command, [...baseFields, 'context', 'darts', 'finish', 'metadata'], 'Record visit command');
        const context = normalizedContext(command.context);
        checkedFields(command.metadata, ['visitId', 'nextLegId', 'now'], 'X01 operation metadata');
        const metadata = { visitId: requiredText(command.metadata.visitId, 'Visit ID'),
            nextLegId: requiredText(command.metadata.nextLegId, 'Next leg ID'), now: requiredText(command.metadata.now, 'Timestamp') };
        if (!Array.isArray(command.darts) || command.darts.length < 1 || command.darts.length > 3) throw new TypeError('A visit has one to three darts');
        if (command.finish !== null && command.finish !== 'end-visit' && command.finish !== 'confirm-visit') throw new TypeError('Invalid visit completion');
        const darts = [];
        for (const input of command.darts) {
            const validated = validateDetailedDartInput(input);
            if (!validated.valid) return { status: 'rejected', reason: 'invalid-dart', error: validated.error };
            darts.push(validated.value);
        }
        return finish({ ...command, context, metadata, darts, finish: command.finish }, [context, metadata, darts, command.finish]);
    }
    if (kind === 'record-dart' || kind === 'end-visit' || kind === 'confirm-visit') {
        const fields = [...baseFields, 'context', 'metadata'];
        if (kind === 'record-dart') fields.push('input');
        checkedFields(command, fields, 'Score command');
        const context = normalizedContext(command.context);
        checkedFields(command.metadata, ['visitId', 'nextLegId', 'now'], 'X01 operation metadata');
        const metadata = { visitId: requiredText(command.metadata.visitId, 'Visit ID'),
            nextLegId: requiredText(command.metadata.nextLegId, 'Next leg ID'), now: requiredText(command.metadata.now, 'Timestamp') };
        if (kind === 'record-dart') {
            const validated = validateDetailedDartInput(command.input);
            if (!validated.valid) return { status: 'rejected', reason: 'invalid-dart', error: validated.error };
            return finish({ ...command, context, metadata, input: validated.value }, [context, metadata, validated.value]);
        }
        return finish({ ...command, context, metadata }, [context, metadata]);
    }
    if (kind === 'undo-dart' || kind === 'clear-visit' || kind === 'reopen-visit' || kind === 'undo-visit') {
        checkedFields(command, [...baseFields, 'context'], 'Correct visit command');
        const context = normalizedContext(command.context);
        return finish({ ...command, context }, [context]);
    }
    throw new TypeError('Unsupported X01 command');
}

const matchRow = (id: string) => ({ kind: 'first', sql: 'SELECT * FROM x01_matches WHERE id = ?', params: [id] } as const);
const participants = (id: string) => ({
    kind: 'all', sql: 'SELECT player_id FROM x01_match_players WHERE match_id = ? ORDER BY position', params: [id],
} as const);

function historyReads(matchId: string, legId?: string, archived = false) {
    let where = legId === undefined ? 'WHERE match_id = ?' : 'WHERE match_id = ? AND leg_id = ?';
    if (archived) where += ' AND leg_id IN (SELECT id FROM x01_legs WHERE match_id = ? AND winner_player_id IS NOT NULL)';
    const params = legId === undefined ? [matchId] : [matchId, legId];
    if (archived) params.push(matchId);
    return [
        { kind: 'all', sql: 'SELECT * FROM x01_visits ' + where + ' ORDER BY leg_id, sequence', params },
        { kind: 'all', sql: 'SELECT * FROM x01_visit_darts ' + where + ' ORDER BY leg_id, visit_id, position', params },
    ] as const;
}

function planReads(command: X01Command, imported: boolean): AllRequest[] {
    if (command.kind === 'undo-checkout') {
        const { matchId, legId, expectedRevision } = command;
        return [
            { kind: 'all', sql: 'SELECT command_content FROM command_receipts WHERE committed_revision = ?', params: [expectedRevision] },
            { ...matchRow(matchId), kind: 'all' }, participants(matchId),
            { kind: 'all', sql: 'SELECT * FROM x01_legs WHERE match_id = ? AND winner_player_id IS NOT NULL ORDER BY sequence', params: [matchId] },
            ...historyReads(matchId, legId),
            { kind: 'all', sql: 'SELECT 1 FROM x01_visits WHERE match_id = ? AND leg_id = (SELECT leg_id FROM x01_workspace) LIMIT 1', params: [matchId] },
        ];
    }
    if (command.kind === 'start-match' || command.kind === 'delete-match') {
        const reads: AllRequest[] = [{ kind: 'all', sql: 'SELECT id FROM x01_matches WHERE id = ?', params: [command.matchId] }];
        if (command.kind === 'start-match') {
            const ids = command.config.playerIds;
            reads.push({ kind: 'all', sql: 'SELECT count(*) AS count FROM players WHERE id IN (' + ids.map(() => '?').join(', ') + ')', params: ids });
            if (imported) reads.push({ ...reservedHistoryRoot('x01_matches', command.matchId, true), kind: 'all' });
        }
        return reads;
    }
    if (command.kind === 'abandon-match') return [];
    if ('metadata' in command) return [latestSequenceRead];
    return [latestVisitRead, latestDartsRead];
}

// The immediately preceding scoring receipt binds this correction to one exact
// checkout. An old match ID plus a newly observed global revision is insufficient.
function checkoutEvidence(command: Extract<X01Command, { kind: 'undo-checkout' }>, reads: SqlRow[][]) {
    const [receipt, rows, players, headers, visits, darts, openVisits] = reads;
    if (!receipt[0] || !rows[0] || openVisits.length) return;
    const content = text(receipt[0], 'command_content');
    const { expectedRevision } = canonicalReceipt(content, command.authorityEpoch);
    const [domain, kind, , mutation] = JSON.parse(content).slice(-4);
    if (domain !== 'x01' || !['record-dart', 'record-visit', 'confirm-visit', 'end-visit'].includes(kind)
        || expectedRevision + 1 !== command.expectedRevision) return;
    const [context, metadata] = mutation;
    if (context.matchId !== command.matchId || context.legId !== command.legId || metadata.visitId !== command.visitId) return;
    const records = visitsByLeg(visits, darts).get(command.legId) ?? [];
    const finish = records[records.length - 1];
    if (!finish || finish.visit.playerId !== context.playerId || finish.visit.id !== command.visitId) return;
    const legs = headers.map(row => legRecord(row, row.id === command.legId ? records.map(r => r.visit) : []));
    const match = { ...matchSummary(rows[0], players.map(p => text(p, 'player_id'))), legs };
    return { match, finish, nextLegId: metadata.nextLegId as string };
}

export function createX01Repository(authority: CommandAuthority): X01Repository {
    const { database } = authority;
    async function reconcile(identity: PreparedIdentity, acknowledged: boolean, cause?: unknown): Promise<X01CommandResult> {
        try {
            const plannedAt = await authority.captureContinuity();
            const [revisionRow, authorityRow, receipts, ...workspace] = await database.transaction([...authority.reads(identity), ...activeReads]);
            const revision = revisionNumber(revisionRow);
            const receipt = authority.observe(identity, revision, authorityRow, receipts, acknowledged);
            if (receipt?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (receipt?.status === 'committed') {
                return { ...receipt, snapshot: { revision, active: decodeActive(...workspace)?.view ?? null } };
            }
            if (receipt) return receipt;
            if (authority.epoch !== undefined) decodeActive(...workspace);
            return { status: 'retryable', revision, cause };
        } catch (error) {
            return commandFailure(error);
        }
    }

    async function process(input: X01Command, recoverOnly = false, sealed = false): Promise<X01CommandResult> {
        const prepared = prepareX01Command(input);
        if ('status' in prepared) return prepared;
        const { identity, command } = prepared;
        let writes;
        let plannedAt;
        try {
            plannedAt = await authority.captureContinuity();
            const [revisionRow, authorityRow, receipts, head, members, scores, draft, archived, ...extra] = await database.transaction([
                ...authority.reads(identity), ...activeReads,
                ...planReads(command, authority.epoch !== undefined), ...(recoverOnly ? activeHistoryReads : []),
            ]);
            const revision = revisionNumber(revisionRow);
            const receipt = authority.observe(identity, revision, authorityRow, receipts, sealed);
            if (receipt?.status !== 'committed') await authority.checkReady(revision, plannedAt);
            if (receipt && receipt.status !== 'committed') return receipt;
            const active = decodeActive(head, members, scores, draft, archived);
            if (receipt) return { ...receipt, snapshot: { revision, active: active?.view ?? null } };

            if (recoverOnly) {
                const [visits, darts] = extra.slice(-2);
                restoreX01(active, visits, darts);
            }
            const [first, second, reserved] = extra;
            const lifecycleTarget = command.kind === 'start-match' || command.kind === 'delete-match';
            const latest = lifecycleTarget || command.kind === 'undo-checkout' ? undefined : first?.[0];
            const correction = command.kind === 'undo-dart' || command.kind === 'reopen-visit' || command.kind === 'clear-visit' || command.kind === 'undo-visit';
            writes = planX01(command, active, {
                checkout: command.kind === 'undo-checkout' ? checkoutEvidence(command, extra as SqlRow[][]) : undefined,
                targetExists: !!first?.[0] || (command.kind === 'start-match' && authority.epoch !== undefined && !!reserved?.[0]),
                participantCount: command.kind === 'start-match' ? integer(second[0], 'count') : 0,
                latestSequence: latest ? integer(latest, 'sequence') : 0,
                correction: correction && latest ? {
                    record: visitRecord(latest, second.map(dartRecord)),
                    previousRemaining: integer(latest, 'previous_remaining'),
                } : null,
            });
            if (typeof writes === 'string') return { status: 'rejected', reason: writes };
        } catch (error) {
            return commandFailure(error);
        }
        if (recoverOnly) return { status: 'retryable', revision: identity.expectedRevision };
        try {
            await authority.commit(identity, writes, plannedAt);
        } catch (error) {
            const failure = commandFailure(error);
            if (failure.status === 'quarantined') return failure;
            return reconcile(identity, false, error);
        }
        return reconcile(identity, true);
    }

    return {
        async listMatches() {
            const [rows, members] = await database.transaction([
                { kind: 'all', sql: 'SELECT * FROM x01_matches ORDER BY created_at DESC, id' },
                { kind: 'all', sql: 'SELECT match_id, player_id FROM x01_match_players ORDER BY match_id, position' },
            ]);
            const groups = new Map<string, string[]>();
            for (const row of members) {
                const id = text(row, 'match_id');
                const group = groups.get(id) ?? [];
                group.push(text(row, 'player_id'));
                groups.set(id, group);
            }
            return rows.map(row => matchSummary(row, groups.get(text(row, 'id')) ?? []));
        },
        async findMatch(id) {
            const matchId = bindableText(id, 'Match ID');
            const [match, members, legRows, visits, darts] = await database.transaction([
                matchRow(matchId), participants(matchId),
                { kind: 'all', sql: 'SELECT * FROM x01_legs WHERE match_id = ? AND winner_player_id IS NOT NULL ORDER BY sequence', params: [matchId] },
                ...historyReads(matchId, undefined, true),
            ]);
            if (!match) return null;
            const playerIds = members.map(row => text(row, 'player_id'));
            const grouped = visitsByLeg(visits, darts);
            const legs = legRows.map(row => legRecord(row, grouped.get(text(row, 'id'))?.map(item => item.visit) ?? []));
            return { ...matchSummary(match, playerIds), legs, legWinsByPlayer: legWins(playerIds, legs) };
        },
        async findLeg(id, leg) {
            const matchId = bindableText(id, 'Match ID');
            const legId = bindableText(leg, 'Leg ID');
            const [row, visits, darts] = await database.transaction([
                { kind: 'first', sql: 'SELECT * FROM x01_legs WHERE match_id = ? AND id = ?', params: [matchId, legId] },
                ...historyReads(matchId, legId),
            ]);
            return row ? legRecord(row, visitsByLeg(visits, darts).get(legId)?.map(item => item.visit) ?? []) : null;
        },
        async readVisits(matchId, legId) {
            const [visits, darts] = await database.transaction(historyReads(bindableText(matchId, 'Match ID'), bindableText(legId, 'Leg ID')));
            return visitsByLeg(visits, darts).get(legId) ?? [];
        },
        async readDarts(matchId, legId, visitId) {
            const darts = await database.query({ kind: 'all',
                sql: 'SELECT * FROM x01_visit_darts WHERE match_id = ? AND leg_id = ? AND visit_id = ? ORDER BY position',
                params: [bindableText(matchId, 'Match ID'), bindableText(legId, 'Leg ID'), bindableText(visitId, 'Visit ID')] });
            return darts.map(dartRecord);
        },
        async snapshot() {
            const [revision, ...workspace] = await database.transaction([readRevision, ...activeReads]);
            return { revision: revisionNumber(revision), active: decodeActive(...workspace)?.view ?? null };
        },
        async restoreActive() {
            const [row, head, members, scores, draft, legs, visits, darts] = await database.transaction([
                readRevision, ...activeReads, ...activeHistoryReads,
            ]);
            const revision = revisionNumber(row);
            const info = decodeActive(head, members, scores, draft, legs);
            return { revision, active: restoreX01(info, visits, darts) };
        },
        execute: input => process(input),
        async recover(input, sealed = false) {
            if (authority.epoch !== undefined) return process(input, true, sealed);
            const prepared = prepareX01Command(input);
            return 'status' in prepared ? prepared : reconcile(prepared.identity, sealed);
        },
    };
}

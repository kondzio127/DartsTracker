
import type { SqlRow } from '../databaseOwner';
import type { DartMultiplier, Leg, Match, Visit } from '../../types/domain';
import type { DetailedDartInput, IntendedTarget } from '../../types/scoring';
import type { DartThrow, X01LegState } from '../../engine/x01';
import { validateIntendedTarget } from '../../engine/scoringValidation';

export interface X01InputContext {
    readonly matchId: string;
    readonly legId: string;
    readonly playerId: string;
    readonly inputRevision: number;
}
export type X01MatchSummary = Omit<Match, 'legs' | 'legWinsByPlayer'>;
export interface X01DartRecord {
    position: number;
    score: number | null;
    segment: number | null;
    multiplier: DartMultiplier | null;
    source: DetailedDartInput['source'] | null;
    intendedTarget?: IntendedTarget;
    /** Archival evidence that could not be interpreted as a recorded target. */
    unparsedIntention?: string;
}
export type DraftDart = DartThrow & Pick<X01DartRecord, 'source' | 'intendedTarget'>;
export interface X01VisitRecord {
    sequence: number;
    dartsUsed: number | null;
    visit: Visit;
    darts: X01DartRecord[];
}
export interface X01ActiveSnapshot {
    context: X01InputContext;
    match: X01MatchSummary;
    leg: Omit<X01LegState, 'visits'>;
    legWinsByPlayer: Record<string, number>;
    draft: DraftDart[];
}
export interface X01Snapshot {
    revision: number;
    active: X01ActiveSnapshot | null;
}
export interface X01Restoration {
    revision: number;
    active: (Omit<X01ActiveSnapshot, 'match' | 'leg'> & { match: Match; leg: X01LegState }) | null;
}

const activeMatch = '(SELECT match_id FROM x01_workspace WHERE id = 1)';
export const activeReads = [
    { kind: 'first', sql: `SELECT m.*, w.leg_id, w.player_id, w.turn_start_remaining, w.turn_status, w.input_revision,
        l.sequence AS leg_sequence, l.starting_player_id, l.winner_player_id
        FROM x01_workspace w JOIN x01_matches m ON m.id = w.match_id
        JOIN x01_legs l ON l.match_id = w.match_id AND l.id = w.leg_id WHERE w.id = 1` },
    { kind: 'all', sql: 'SELECT player_id FROM x01_match_players WHERE match_id = ' + activeMatch + ' ORDER BY position' },
    { kind: 'all', sql: 'SELECT player_id, remaining FROM x01_workspace_scores WHERE workspace_id = 1' },
    { kind: 'all', sql: 'SELECT * FROM x01_workspace_darts WHERE workspace_id = 1 ORDER BY position' },
    { kind: 'all', sql: 'SELECT * FROM x01_legs WHERE match_id = ' + activeMatch + ' AND winner_player_id IS NOT NULL ORDER BY sequence' },
] as const;

const visitScope = `FROM x01_workspace w JOIN x01_visits v
    ON v.match_id = w.match_id AND v.leg_id = w.leg_id WHERE w.id = 1`;
const latestVisitOrder = 'ORDER BY v.sequence DESC LIMIT 1';
const noDraft = 'NOT EXISTS (SELECT 1 FROM x01_workspace_darts WHERE workspace_id = 1)';
export const latestSequenceRead = { kind: 'all',
    sql: 'SELECT v.sequence ' + visitScope + ' ' + latestVisitOrder,
} as const;
export const latestVisitRead = {
    kind: 'all', sql: `SELECT v.*, COALESCE(
        (SELECT previous.remaining_after FROM x01_visits previous
            WHERE previous.match_id = v.match_id AND previous.leg_id = v.leg_id AND previous.player_id = v.player_id
                AND previous.sequence < v.sequence ORDER BY previous.sequence DESC LIMIT 1),
        (SELECT start_score FROM x01_matches WHERE id = v.match_id)
    ) AS previous_remaining ${visitScope} AND ${noDraft} ${latestVisitOrder}`,
} as const;
export const latestDartsRead = {
    kind: 'all', sql: `SELECT d.* FROM x01_workspace w JOIN x01_visit_darts d
        ON d.match_id = w.match_id AND d.leg_id = w.leg_id
        WHERE w.id = 1 AND ${noDraft}
            AND d.visit_id = (SELECT v.id ${visitScope} ${latestVisitOrder}) ORDER BY d.position`,
} as const;

export const activeHistoryReads = [
    { kind: 'all', sql: 'SELECT * FROM x01_visits WHERE match_id = ' + activeMatch + ' ORDER BY leg_id, sequence' },
    { kind: 'all', sql: 'SELECT * FROM x01_visit_darts WHERE match_id = ' + activeMatch + ' ORDER BY leg_id, visit_id, position' },
] as const;

export function text(row: SqlRow, key: string): string {
    const value = row[key];
    if (typeof value !== 'string') throw new Error('Invalid stored X01 text ' + key);
    return value;
}
export function integer(row: SqlRow, key: string): number {
    const value = row[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Invalid stored X01 integer ' + key);
    return value;
}
function optionalText(row: SqlRow, key: string): string | undefined {
    return row[key] === null ? undefined : text(row, key);
}
function optionalInteger(row: SqlRow, key: string): number | undefined {
    return row[key] === null ? undefined : integer(row, key);
}
function multiplier(row: SqlRow): DartMultiplier | null {
    if (row.multiplier === null) return null;
    if (row.multiplier === 1 || row.multiplier === 2 || row.multiplier === 3) return row.multiplier;
    throw new Error('Invalid stored X01 multiplier');
}
export function matchSummary(row: SqlRow, playerIds: string[]): X01MatchSummary {
    const { status, visit_completion_policy: policy } = row;
    if (status !== 'IN_PROGRESS' && status !== 'COMPLETED' && status !== 'ABANDONED') throw new Error('Invalid X01 match status');
    if (policy !== 'automatic' && policy !== 'manual' && policy !== null) throw new Error('Invalid X01 completion policy');
    return { id: text(row, 'id'), mode: 'X01', startScore: integer(row, 'start_score'), playerIds, status,
        bestOfLegs: optionalInteger(row, 'best_of_legs'), bestOfSets: optionalInteger(row, 'best_of_sets'),
        visitCompletionPolicy: policy ?? undefined, createdAt: text(row, 'created_at'),
        finishedAt: optionalText(row, 'finished_at'), abandonedAt: optionalText(row, 'abandoned_at') };
}
export function legRecord(row: SqlRow, visits: Visit[]): Leg {
    return { id: text(row, 'id'), matchId: text(row, 'match_id'), sequence: integer(row, 'sequence'),
        startingPlayerId: text(row, 'starting_player_id'), winnerPlayerId: optionalText(row, 'winner_player_id'), visits };
}
export function dartRecord(row: SqlRow): X01DartRecord {
    const { source } = row;
    if (source !== null && source !== 'keypad' && source !== 'dartboard') throw new Error('Invalid stored dart source');
    const encoded = optionalText(row, 'intention');
    let intendedTarget: IntendedTarget | undefined;
    let unparsedIntention: string | undefined;
    if (encoded !== undefined) {
        try {
            const target = validateIntendedTarget(JSON.parse(encoded));
            if (target.valid) intendedTarget = target.value;
            else unparsedIntention = encoded;
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            unparsedIntention = encoded;
        }
    }
    return { position: integer(row, 'position'), score: optionalInteger(row, 'score') ?? null,
        segment: optionalInteger(row, 'segment') ?? null, multiplier: multiplier(row), source,
        intendedTarget, ...(unparsedIntention === undefined ? {} : { unparsedIntention }) };
}
export function visitRecord(row: SqlRow, darts: X01DartRecord[]): X01VisitRecord {
    const dartsUsed = optionalInteger(row, 'darts_used') ?? null;
    // A partial sequence with an unknown count can have unobserved trailing darts.
    // Sparse positions retain that uncertainty for calculators without creating dart records.
    const slots = Math.max(dartsUsed ?? (darts.length ? 3 : 0), ...darts.map(dart => dart.position));
    const scores = new Array<number>(slots);
    const countConflicts = dartsUsed !== null && darts.some(dart => dart.position > dartsUsed);
    const segments = new Array<number>(slots);
    const multipliers = new Array<DartMultiplier>(slots);
    for (const dart of darts) {
        const index = dart.position - 1;
        if (!countConflicts && dart.score !== null) scores[index] = dart.score;
        if (dart.segment !== null) segments[index] = dart.segment;
        if (dart.multiplier !== null) multipliers[index] = dart.multiplier;
    }
    return { sequence: integer(row, 'sequence'), dartsUsed, darts, visit: {
        id: text(row, 'id'), legId: text(row, 'leg_id'), playerId: text(row, 'player_id'),
        scores, segments: segments.some(() => true) ? segments : undefined,
        multipliers: multipliers.some(() => true) ? multipliers : undefined,
        totalScore: integer(row, 'credited_total'), remainingBefore: integer(row, 'remaining_before'),
        remainingAfter: integer(row, 'remaining_after'), isBust: row.is_bust === 1, isCheckout: row.is_checkout === 1,
        createdAt: text(row, 'created_at'),
    } };
}

/** Group within one match, retaining parent-scoped identities and positions. */
export function visitsByLeg(rows: SqlRow[], dartRows: SqlRow[]): Map<string, X01VisitRecord[]> {
    const key = (leg: string, visit: string) => JSON.stringify([leg, visit]);
    const darts = new Map<string, X01DartRecord[]>();
    for (const row of dartRows) {
        const id = key(text(row, 'leg_id'), text(row, 'visit_id'));
        const group = darts.get(id) ?? [];
        group.push(dartRecord(row));
        darts.set(id, group);
    }
    const visits = new Map<string, X01VisitRecord[]>();
    for (const row of rows) {
        const legId = text(row, 'leg_id');
        const group = visits.get(legId) ?? [];
        group.push(visitRecord(row, darts.get(key(legId, text(row, 'id'))) ?? []));
        visits.set(legId, group);
    }
    return visits;
}
export function legWins(playerIds: string[], legs: Leg[]): Record<string, number> {
    const wins: Record<string, number> = Object.fromEntries(playerIds.map(id => [id, 0]));
    for (const leg of legs) {
        if (leg.winnerPlayerId !== undefined) wins[leg.winnerPlayerId]++;
    }
    return wins;
}
export interface ActiveData {
    view: X01ActiveSnapshot;
    archivedLegs: Leg[];
    legSequence: number;
}
export function decodeActive(head: SqlRow | null, participants: SqlRow[], scoreRows: SqlRow[], draftRows: SqlRow[], archived: SqlRow[]): ActiveData | null {
    if (!head) return null;
    const playerIds = participants.map(row => text(row, 'player_id'));
    const match = matchSummary(head, playerIds);
    const context: X01InputContext = { matchId: match.id, legId: text(head, 'leg_id'),
        playerId: text(head, 'player_id'), inputRevision: integer(head, 'input_revision') };
    const startAt = playerIds.indexOf(text(head, 'starting_player_id'));
    const scoresByPlayer = Object.fromEntries(scoreRows.map(row => [text(row, 'player_id'), integer(row, 'remaining')]));
    const turnStatus = head.turn_status;
    if (match.status !== 'IN_PROGRESS' || head.winner_player_id !== null || startAt < 0 || playerIds.includes('') || !playerIds.includes(context.playerId)
        || scoreRows.length !== playerIds.length || playerIds.some(id => !Object.prototype.hasOwnProperty.call(scoresByPlayer, id))
        || (turnStatus !== 'IN_PROGRESS' && turnStatus !== 'BUST' && turnStatus !== 'CHECKOUT')) {
        throw new Error('Invalid stored X01 workspace');
    }
    const draft = draftRows.map((row, index): DraftDart => {
        const dart = dartRecord(row);
        if (dart.position !== index + 1 || dart.score === null || dart.segment === null || dart.multiplier === null || dart.unparsedIntention !== undefined) {
            throw new Error('Invalid stored X01 draft slots');
        }
        return { score: dart.score, segment: dart.segment, multiplier: dart.multiplier, source: dart.source, intendedTarget: dart.intendedTarget };
    });
    const playerOrder = [...playerIds.slice(startAt), ...playerIds.slice(0, startAt)];
    const archivedLegs = archived.map(row => legRecord(row, []));
    const leg: Omit<X01LegState, 'visits'> = { startScore: match.startScore, playerOrder, scoresByPlayer,
        currentPlayerId: context.playerId, turnStartRemaining: integer(head, 'turn_start_remaining'), turnStatus,
        turnDarts: draft.map(({ segment, multiplier: ring, score }) => ({ segment, multiplier: ring, score })) };
    return { view: { context, match, leg, legWinsByPlayer: legWins(playerIds, archivedLegs), draft },
        archivedLegs, legSequence: integer(head, 'leg_sequence') };
}

export function restoreX01(active: ActiveData | null, rows: SqlRow[], slots: SqlRow[]): X01Restoration['active'] {
    if (!active) return null;
    const { view } = active;
    const groups = visitsByLeg(rows, slots);
    const visits = (id: string) => groups.get(id)?.map(item => item.visit) ?? [];
    return { ...view, match: { ...view.match, legWinsByPlayer: view.legWinsByPlayer,
        legs: active.archivedLegs.map(leg => ({ ...leg, visits: visits(leg.id) })) },
        leg: { ...view.leg, visits: visits(view.context.legId) } };
}

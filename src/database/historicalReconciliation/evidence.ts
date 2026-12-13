import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { collisionIdentity, member, scalar, type Occurrence } from './source';
import { length64, requireProof, type Row } from './snapshot';

export type EvidenceNode = Occurrence;
export type Fact = string | number | boolean | null;
export type Value = Fact | Value[] | { [key: string]: Value };
export type Obj = { [key: string]: Value };
export const equal = isDeepStrictEqual;
export const textValue = (v: unknown): v is string => typeof v === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(v);
export const idValue = (v: unknown): v is string => textValue(v) && v.length > 0;
export const integer = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
export const timeValue = (v: unknown): v is string => idValue(v) && Number.isFinite(Date.parse(v));
export const fits = (...parts: (string | number)[]) => JSON.stringify(parts).length <= 32768;
export const list = (node: EvidenceNode | undefined) => node?.kind === 'array' ? node.children : [];
export const origin = (archiveId: string, n: EvidenceNode) => ({
    archiveId, nodeId: n.id, parentNode: n.parent,
    siblingIndex: n.sibling, valueRange: [n.start, n.end] as const
});
export function generated(kind: 'classic-workspace' | 'x01-recovered-leg', archive: string, node: EvidenceNode) {
    return (kind === 'classic-workspace' ? 'classic-import-' : 'x01-recovered-') + createHash('sha256')
        .update('DartsTracker/' + kind + '/1\0', 'ascii').update(Buffer.from(archive, 'hex')).update(length64(node.id)).digest('hex');
}

// Mapping v2 codes in the approved dictionary. Interpreting their meaning is verifier-owned.
const names = new Map<string, number>();
for (const [start, group] of [
    [1, 'version state players matches aroundTheClockSessions practice'], [10, 'id name nickname flag isHidden createdAt'],
    [20, 'mode startScore bestOfLegs bestOfSets status finishedAt abandonedAt playerIds legs legWinsByPlayer visitCompletionPolicy matchId sequence startingPlayerId winnerPlayerId visits legId playerId scores segments multipliers totalScore remainingBefore remainingAfter isBust isCheckout currentMatch currentLegId currentLegState currentLegWins playerOrder scoresByPlayer currentPlayerId turnStartRemaining turnStatus turnDarts score segment multiplier'],
    [60, 'maxTarget dartsThrown bestStreak results completed targetReached hitsByNumber aroundTheClockPlayerIds aroundTheClockStatesByPlayer aroundTheClockCurrentPlayerIndex aroundTheClockDartInTurn aroundTheClockStartedAt aroundTheClockWinnerPlayerId aroundTheClockUndoStack currentTarget currentStreak isFinished statesByPlayer currentPlayerIndex dartInTurn sessionsLength'],
    [90, 'current history reviewSessionId rulesRevision endedAt nextOrdinal attempts ordinal input kind outcome source intendedTarget landing'],
    [110, 'member alias ordinalSlot workspaceIdentity'], [65535, 'unknown']
] as const) group.split(' ').forEach((name, i) => names.set(name, start + i));

type Decision = [number, number, number | null, string, string, number, number | null];
type SqlCell = string | number | null;
type Item = { kind: string; disposition: string; witness: number | null };
export class Ledger {
    readonly players = new Set<string>();
    readonly items = new Map<number, Item>();
    readonly compatibility: object[] = [];
    readonly blockers: { code: string; nodeId?: number; offset?: number }[] = [];
    readonly generatedIdentities: { nodeId: number; target: string; id: string }[] = [];
    readonly lanes = { classic: 0, standard: 0 };
    readonly tokens: Record<string, number> = {};
    readonly stats = {
        x01: {
            visits: 0, creditedVisits: 0, creditedPoints: 0, attemptedVisits: 0, attemptedPoints: 0,
            knownCountVisits: 0, knownDarts: 0, unknownCountVisits: 0, landings: 0, misses: 0, doubles: 0,
            bulls: 0, modernFinishes: 0, legacyFinishes: 0, averagePoints: 0, averageDarts: 0,
            firstNineDarts: 0, firstNinePoints: 0, winningLegsWithDartCount: 0
        },
        classic: {
            aggregateSessions: 0, recordedSessionDarts: 0, sessionDartObservations: 0, verifiedResults: 0,
            hits: 0, darts: 0, undoHits: 0, undoMisses: 0
        },
        standard: { sourceAttempts: 0, replayed: 0, detailed: 0, quick: 0, hits: 0, misses: 0, offTarget: 0, excluded: 0 }
    };
    restoredX01: object | null = null;
    readonly draftUndo: { count: number; remaining: number; status: string }[] = [];
    restoredClassic: object | null = null;
    restoredPractice: object | null = null;
    frames = 0;
    format = 1;
    gameplayGroups = 0;
    bindings = 0;
    decisionCount = 0;
    private replayCount = 0;
    replay(n: EvidenceNode) { requireProof(++this.replayCount <= 250000, 'replay-capacity', n.id); }
    private readonly seen = new Set<number>();
    private readonly decisions = new Map<number, Map<number, Map<number, Decision>>>();
    private readonly rows = new Map<string, Map<string, number>>();
    private readonly used = new Set<number>();
    coverage = { nodes: 0, classifiedOccurrences: 0, excludedOccurrences: 0, decisions: 0, bindings: 0 };
    constructor(readonly archive: string, readonly text: string, readonly nodes: EvidenceNode[]) { }
    value(n: EvidenceNode | undefined) { return scalar(this.text, n); }
    get(n: EvidenceNode | undefined, k: string) { return this.value(member(n, k)); }
    object(n: EvidenceNode | undefined): Obj {
        // Only values from unique decoded names are exposed. Invalid or oversized typed numerics remain unusable.
        const decode = (x: EvidenceNode): Value => {
            if (x.kind === 'array') return x.children.map(decode);
            if (x.members) return Object.fromEntries([...x.members].map(([k, entries]) =>
                [k, entries.length === 1 ? decode(entries[0]) : NaN]));
            return this.value(x) ?? (x.kind === 'null' ? null : NaN);
        };
        return n?.kind === 'object' ? decode(n) as Obj : {};
    }
    ids(nodes: EvidenceNode[], key = 'id') {
        const counts = new Map<Fact, number>();
        for (const node of nodes) for (const entry of node.members?.get(key) ?? []) {
            const v = collisionIdentity(this.text, entry);
            if (v !== undefined && v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
        }
        return counts;
    }
    roster(v: unknown): v is string[] {
        return Array.isArray(v) && v.length >= 1 && v.length <= 4 && new Set(v).size === v.length &&
            v.every(id => this.players.has(id));
    }
    block(code: string, n: EvidenceNode) { this.blockers.push({ code, nodeId: n.id }); }
    item(n: EvidenceNode, kind: string, disposition: string, witness: EvidenceNode | null = null) {
        this.items.set(n.id, { kind, disposition, witness: witness?.id ?? null });
    }
    bind(n: EvidenceNode, table: string, key: (string | number)[], generatedId?: string) {
        requireProof(fits(...key), 'binding-budget', n.id);
        this.bindings++;
        this.row('historical_binding', this.archive, n.id, table, Buffer.from(JSON.stringify(key), 'utf16le').toString('hex'), Number(!!generatedId));
        if (generatedId) this.generatedIdentities.push({ nodeId: n.id, target: table, id: generatedId });
    }
    row(table: string, ...v: SqlCell[]) {
        const data = this.rows.get(table) ?? new Map();
        this.rows.set(table, data);
        const key = JSON.stringify(v);
        data.set(key, (data.get(key) ?? 0) + 1);
    }
    observe(n: EvidenceNode, name: string, child: EvidenceNode | undefined, disposition = 'exact', rule = 1, state?: string, witness?: EvidenceNode) {
        const code = names.get(name);
        requireProof(code !== undefined, 'dictionary', n.id);
        const evidence = state ?? (!child ? 'absent' : child.kind === 'null' ? 'null' :
            child.kind === 'number' && this.value(child) === 0 ? 'zero' :
                ((child.kind === 'array' || child.kind === 'object') && !child.children.length ||
                    child.kind === 'string' && child.end - child.start === 2) ? 'empty' : 'value');
        const fields = this.decisions.get(n.id) ?? new Map();
        this.decisions.set(n.id, fields);
        const group = fields.get(code) ?? new Map();
        fields.set(code, group);
        if (!group.has(child?.id ?? -1)) requireProof(++this.decisionCount <= 500000, 'mapping-capacity', n.id);
        group.set(child?.id ?? -1, [n.id, code, child?.id ?? null, disposition, evidence, rule, witness?.id ?? null]);
        if (child) this.seen.add(child.id);
    }
    /** Inspect the fields used by a domain rule. A trailing ? marks an optional member.
     * Types are lexical JSON kinds with additional historical transport, date and range checks. */
    fields(n: EvidenceNode, spec: string, editable = true, extra = '', dynamic = false) {
        const tokens = spec.split(' ').filter(Boolean);
        const known = new Set([...tokens.map(t => t.split(':')[0].replace('?', '')), ...extra.split(' ')]);
        let ok = n.kind === 'object';
        for (const [key, entries] of n.members ?? []) {
            if (entries.length > 1 || !known.has(key)) {
                if (editable || entries.length > 1) ok = false;
                for (const entry of entries) this.observe(n, dynamic ? 'member' : known.has(key) ? key : 'unknown', entry,
                    editable ? 'blocker' : 'unsupported', entries.length > 1 ? 5 : 3, entries.length > 1 ? 'contradictory' : undefined);
            }
        }
        for (const token of tokens) {
            const [label, type] = token.split(':');
            const key = label.replace('?', '');
            const optional = label.endsWith('?');
            const entries = n.members?.get(key) ?? [];
            const field = dynamic ? 'member' : key;
            if (entries.length > 1) continue;
            const child = entries[0];
            const rejected = editable ? 'blocker' : 'compatibility';
            if (!child) {
                ok &&= optional;
                this.observe(n, field, undefined, optional ? 'exact' : rejected, optional ? 1 : 4, n.kind === 'object' ? 'absent' : 'uninspectable');
                continue;
            }
            const v = this.value(child);
            const good = type === 's' ? idValue(v) : type === 'text' ? textValue(v) : type === 'date' ? timeValue(v) :
                type === 'a' ? child.kind === 'array' : type === 'o' ? child.kind === 'object' :
                    type === 'b' ? child.kind === 'boolean' : integer(v, Number(type.split('-')[0]), Number(type.split('-')[1] ?? Number.MAX_SAFE_INTEGER));
            if (!good) {
                ok = false;
                this.observe(n, field, child, rejected, 4, child.kind === 'null' ? 'null' : 'malformed');
            } else {
                this.observe(n, field, child);
                if (type === 'a') for (const entry of child.children) this.observe(child, 'member', entry, 'exact', 7);
            }
        }
        return ok;
    }
    finalize() {
        for (const n of this.nodes) if (n.parent !== null && !this.seen.has(n.id)) this.observe(this.nodes[n.parent], 'unknown', n, 'unsupported', 10);
        const scope: (Item | undefined)[] = [];
        for (const n of this.nodes) scope.push(this.items.get(n.id) ?? (n.parent === null ? undefined : scope[n.parent]));
        const classes = new Uint8Array(this.nodes.length);
        for (const [id, item] of this.items) this.row('historical_item', this.archive, id, item.kind, item.disposition, item.witness);
        for (const fields of this.decisions.values()) for (const group of fields.values()) {
            const entries = [...group.values()].sort((a, b) => (a[2] ?? -1) - (b[2] ?? -1));
            entries.forEach(([owner, code, value, original, evidence, rule, witness], i) => {
                const scoped = scope[value ?? owner]?.disposition;
                const disposition = original === 'exact' && scoped && scoped !== 'normalized'
                    ? scoped === 'unsupported' ? 'unsupported' : 'compatibility' : original;
                this.row('historical_field_decision', this.archive, owner, code, i, value, disposition, evidence, rule, witness);
                if (value !== null) classes[value] = Math.max(classes[value], ['unsupported', 'blocker'].includes(disposition) ? 2 : 1);
            });
        }
        this.decisions.clear();
        this.coverage = {
            nodes: this.nodes.length, classifiedOccurrences: classes.reduce((a, v) => a + Number(v === 1), 0),
            excludedOccurrences: classes.reduce((a, v) => a + Number(v === 2), 0), decisions: this.decisionCount, bindings: this.bindings
        };
        this.row('practice_format', 1, this.format);
        this.row('game_revision', 1, Math.max(1, this.frames));
        this.row('game_history_order', 'classic', this.lanes.classic);
        this.row('game_history_order', 'standard', this.lanes.standard);
    }
    check(table: string, row: Row) {
        if (table === 'historical_source_node') {
            const n = this.nodes[Number(row.node_id)];
            requireProof(n && !this.used.has(n.id) && equal([this.archive, n.id, n.parent, n.sibling, n.occurrence, n.keyStart, n.keyEnd, n.start, n.end, n.kind],
                Object.entries(row).filter(([k]) => !k.startsWith('raw_') && !k.startsWith('type_')).map(([, v]) => v)), 'source-occurrence', n?.id);
            this.used.add(n.id);
            return;
        }
        const values = Object.entries(row).filter(([k]) => !k.startsWith('raw_') && !k.startsWith('type_')).map(([, v]) =>
            v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v);
        const key = JSON.stringify(values);
        const rows = this.rows.get(table);
        const count = rows?.get(key);
        requireProof(rows && count, 'unexpected-row-' + table, typeof row.item_node === 'number' ? row.item_node : undefined);
        if (count === 1) rows.delete(key); else rows.set(key, count - 1);
    }
    finish() {
        requireProof(this.used.size === this.nodes.length, 'missing-source-occurrence');
        for (const [name, rows] of this.rows) requireProof(!rows.size, 'missing-row-' + name);
    }
}

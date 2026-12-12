import type { SqlValue } from '../databaseOwner';
import type { CompatibilityRecord, SourceOccurrence } from '../repositories/historicalMembership';
import { bindableText } from '../repositories/commandProtocol';
import { utf16le } from './sourceCapture';
import type { SourceIndex, SourceNode, ValueKind } from './sourceIndex';

export const mappingVersion = 2;
export const importerVersion = 2;
export const decisionLimit = 500_000;

export const fields = {
    version: 1, state: 2, players: 3, matches: 4, aroundTheClockSessions: 5, practice: 6,
    id: 10, name: 11, nickname: 12, flag: 13, isHidden: 14, createdAt: 15,
    mode: 20, startScore: 21, bestOfLegs: 22, bestOfSets: 23, status: 24, finishedAt: 25, abandonedAt: 26,
    playerIds: 27, legs: 28, legWinsByPlayer: 29, visitCompletionPolicy: 30, matchId: 31, sequence: 32,
    startingPlayerId: 33, winnerPlayerId: 34, visits: 35, legId: 36, playerId: 37, scores: 38, segments: 39,
    multipliers: 40, totalScore: 41, remainingBefore: 42, remainingAfter: 43, isBust: 44, isCheckout: 45,
    currentMatch: 46, currentLegId: 47, currentLegState: 48, currentLegWins: 49, playerOrder: 50, scoresByPlayer: 51,
    currentPlayerId: 52, turnStartRemaining: 53, turnStatus: 54, turnDarts: 55, score: 56, segment: 57, multiplier: 58,
    maxTarget: 60, dartsThrown: 61, bestStreak: 62, results: 63, completed: 64, targetReached: 65, hitsByNumber: 66,
    aroundTheClockPlayerIds: 67, aroundTheClockStatesByPlayer: 68, aroundTheClockCurrentPlayerIndex: 69,
    aroundTheClockDartInTurn: 70, aroundTheClockStartedAt: 71, aroundTheClockWinnerPlayerId: 72, aroundTheClockUndoStack: 73,
    currentTarget: 74, currentStreak: 75, isFinished: 76, statesByPlayer: 77, currentPlayerIndex: 78, dartInTurn: 79,
    sessionsLength: 80, current: 90, history: 91, reviewSessionId: 92, rulesRevision: 93, endedAt: 94, nextOrdinal: 95,
    attempts: 96, ordinal: 97, input: 98, kind: 99, outcome: 100, source: 101, intendedTarget: 102, landing: 103,
    member: 110, alias: 111, ordinalSlot: 112, workspaceIdentity: 113, unknown: 65535,
} as const;
export type Field = keyof typeof fields;
type Disposition = 'exact' | 'compatibility' | 'derived' | 'duplicate' | 'unsupported' | 'blocker';
type Evidence = 'absent' | 'null' | 'zero' | 'empty' | 'value' | 'malformed' | 'contradictory' | 'uninspectable';
export const rules = {
    observed: 1, default: 2, unknown: 3, invalid: 4, ambiguous: 5, equivalent: 6, ordered: 7,
    aggregate: 8, replay: 9, opaque: 10, generated: 11, lifecycle: 12, unsupportedVersion: 13, partial: 14,
} as const;
type Rule = keyof typeof rules;
export type ItemKind = 'player' | 'x01-match' | 'x01-leg' | 'x01-visit' | 'x01-workspace' | 'classic-session'
    | 'classic-workspace' | 'classic-frame' | 'practice-payload' | 'practice-session' | 'practice-attempt';
type ItemDisposition = 'normalized' | 'compatibility' | 'duplicate' | 'unsupported' | 'blocker';
export type BindingTarget = 'players' | 'x01_matches' | 'x01_legs' | 'x01_visits' | 'x01_workspace' | 'classic_sessions'
    | 'classic_workspace' | 'classic_undo' | 'practice_format' | 'practice_sessions' | 'practice_attempts' | 'practice_workspace';

export interface StageRow {
    readonly table: string;
    readonly values: readonly SqlValue[];
}

export interface Mapping {
    readonly players: Set<string>;
    readonly items: Map<number, { kind: ItemKind; disposition: ItemDisposition; duplicate: number | null }>;
    readonly bindings: StageRow[];
    readonly decisions: StageRow[];
    readonly gameplay: StageRow[][];
    readonly blockers: { code: string; nodeId?: number; offset?: number }[];
    readonly compatibility: Map<number, CompatibilityRecord>;
    readonly reservations: { nodeId: number; target: BindingTarget; id: string }[];
    classicHistory: number;
    practiceHistory: number;
    practiceVersion: 1 | 2;
    playableFrames: number;
}

export class MappingLimitError extends Error {
    constructor(readonly offset: number) { super('Historical mapping exceeds its decision or replay budget'); }
}

export function row(table: string, ...values: SqlValue[]): StageRow { return { table, values }; }

export function bindingFits(...key: readonly (string | number)[]) {
    return JSON.stringify(key).length <= 32_768;
}

export function sameData(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
        Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwnProperty.call(b, key) && sameData(a[key], b[key]));
}

type ObjectOptions = { editable?: boolean; dynamic?: boolean; allowed?: readonly Field[] };
export class RecordView {
    private readonly members = new Map<string, SourceNode[]>();
    valid: boolean;
    constructor(readonly map: HistoricalMapping, readonly node: SourceNode, readonly options: ObjectOptions) {
        this.valid = node.kind === 'object';
        if (!this.valid) return;
        for (const member of map.index.entries(node)) {
            const list = this.members.get(member.name!) ?? [];
            list.push(member);
            this.members.set(member.name!, list);
        }
        for (const [name, list] of this.members) {
            const known = options.dynamic || options.allowed?.includes(name as Field);
            const field = options.dynamic ? 'member' : known ? name as Field : 'unknown';
            if (list.length > 1 || !known) {
                if (list.length > 1 || options.editable) this.valid = false;
                for (const member of list) {
                    map.decision(node, field, member, options.editable ? 'blocker' : 'unsupported',
                        list.length > 1 ? 'ambiguous' : 'unknown', list.length > 1 ? 'contradictory' : undefined);
                }
            }
        }
    }

    get(name: Field | string) {
        const values = this.members.get(name);
        return values?.length === 1 ? values[0] : undefined;
    }

    use(name: Field | string, kind: ValueKind, optional = false) {
        const node = this.get(name);
        const field = this.options.dynamic ? 'member' : name as Field;
        if (!node) {
            const uninspectable = this.node.kind !== 'object' || this.members.has(name);
            if (!optional || uninspectable) this.valid = false;
            if (!this.members.has(name)) this.map.decision(this.node, field, undefined,
                optional ? 'exact' : this.options.editable ? 'blocker' : 'compatibility',
                optional ? 'observed' : 'invalid', uninspectable ? 'uninspectable' : 'absent');
            return;
        }
        if (node.kind !== kind) {
            this.reject(field, node, node.kind === 'null' ? 'null' : 'malformed');
            return;
        }
        this.map.decision(this.node, field, node, 'exact', 'observed');
        return node;
    }

    reject(name: Field | string, node: SourceNode, evidence: Evidence = 'malformed') {
        this.valid = false;
        this.map.decision(this.node, this.options.dynamic ? 'member' : name as Field, node,
            this.options.editable ? 'blocker' : 'compatibility', 'invalid', evidence);
    }

    text(name: Field | string, optional = false, empty = false) {
        const node = this.use(name, 'string', optional);
        if (!node) return;
        const text = this.map.index.string(node);
        try {
            if (text === undefined || (!empty && text.length === 0)) throw new Error();
            return bindableText(text, 'Historical text');
        } catch {
            this.reject(name, node);
        }
    }

    time(name: Field, optional = false) {
        const text = this.text(name, optional);
        if (text !== undefined && !Number.isFinite(Date.parse(text))) {
            this.reject(name, this.get(name)!);
            return;
        }
        return text;
    }

    number(name: Field | string, min = 0, max = Number.MAX_SAFE_INTEGER, optional = false) {
        const node = this.use(name, 'number', optional);
        if (!node) return;
        const number = this.map.index.integer(node);
        if (number === undefined || number < min || number > max) {
            this.reject(name, node);
            return;
        }
        return number;
    }

    boolean(name: Field, optional = false) {
        const node = this.use(name, 'boolean', optional);
        if (node) return this.map.index.token(node) === 'true';
    }

    array(name: Field, optional = false) {
        const node = this.use(name, 'array', optional);
        if (!node) return;
        const entries = this.map.index.entries(node);
        for (const entry of entries) this.map.decision(node, 'member', entry, 'exact', 'ordered');
        return entries;
    }

    has(name: Field) { return this.members.has(name); }
    keys() { return [...this.members.keys()]; }
}

export class HistoricalMapping {
    readonly result: Mapping = { players: new Set(), items: new Map(), bindings: [], decisions: [], gameplay: [],
        blockers: [], compatibility: new Map(), reservations: [], classicHistory: 0, practiceHistory: 0, practiceVersion: 1, playableFrames: 0 };
    private readonly decisions = new Map<number, Map<Field, Map<number, StageRow>>>();
    private decisionCount = 0;
    private replayCount = 0;

    constructor(readonly archiveId: string, readonly index: SourceIndex) {}

    object(node: SourceNode, allowed: readonly Field[], editable = false) {
        return new RecordView(this, node, { allowed, editable });
    }

    keyed(node: SourceNode, editable = false) {
        return new RecordView(this, node, { dynamic: true, editable });
    }

    /** Ambiguous records still occupy each identity they could name. */
    identityCounts(nodes: readonly SourceNode[], field: 'id' | 'ordinal' = 'id') {
        const counts = new Map<string | number, number>();
        for (const node of nodes) for (const member of this.index.entries(node)) {
            if (member.name !== field) continue;
            const key = field === 'id' ? this.index.string(member) : this.index.integer(member);
            if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return counts;
    }

    item(node: SourceNode, kind: ItemKind, disposition: ItemDisposition, duplicate: number | null = null) {
        this.result.items.set(node.id, { kind, disposition, duplicate });
    }

    block(code: string, node: SourceNode) {
        this.result.blockers.push({ code, nodeId: node.id });
    }

    origin(node: SourceNode): SourceOccurrence {
        return { archiveId: this.archiveId, nodeId: node.id, parentNode: node.parent, siblingIndex: node.sibling,
            valueRange: [node.valueStart, node.valueEnd] };
    }

    bind(node: SourceNode, target: BindingTarget, key: readonly (string | number)[], generatedId?: string) {
        const bytes = utf16le(JSON.stringify(key));
        if (bytes.length > 65_536) throw new MappingLimitError(node.valueStart);
        if (generatedId !== undefined) this.result.reservations.push({ nodeId: node.id, target, id: generatedId });
        this.result.bindings.push(row('historical_binding', this.archiveId, node.id, target, bytes, Number(generatedId !== undefined)));
    }

    decision(owner: SourceNode, field: Field, value: SourceNode | undefined,
        disposition: Disposition, rule: Rule, state?: Evidence, witness?: SourceNode) {
        const fieldsAtNode = this.decisions.get(owner.id) ?? new Map();
        const evidence = fieldsAtNode.get(field) ?? new Map<number, StageRow>();
        const key = value?.id ?? -1;
        if (!evidence.has(key) && ++this.decisionCount > decisionLimit) throw new MappingLimitError(owner.valueStart);
        const inferred = state ?? this.evidence(value);
        evidence.set(key, row('historical_field_decision', this.archiveId, owner.id, fields[field], 0,
            value?.id ?? null, disposition, inferred, rules[rule], witness?.id ?? null));
        fieldsAtNode.set(field, evidence);
        this.decisions.set(owner.id, fieldsAtNode);
    }

    private evidence(node: SourceNode | undefined): Evidence {
        if (!node) return 'absent';
        if (node.kind === 'null') return 'null';
        if (node.kind === 'number' && this.index.integer(node) === 0) return 'zero';
        if ((node.kind === 'string' && node.valueEnd - node.valueStart === 2)
            || ((node.kind === 'array' || node.kind === 'object') && this.index.nodes[node.id + 1]?.parent !== node.id)) return 'empty';
        return 'value';
    }

    replay(node: SourceNode, count = 1) {
        this.replayCount += count;
        if (this.replayCount > 250_000) throw new MappingLimitError(node.valueStart);
    }

    roster(entries: readonly SourceNode[] | undefined, max: number) {
        if (!entries || entries.length === 0 || entries.length > max) return;
        const ids = entries.map(node => this.index.string(node));
        if (ids.some(id => id === undefined || !this.result.players.has(id)) || new Set(ids).size !== ids.length) return;
        return ids as string[];
    }

    finish(): Mapping {
        const accounted = new Set<number>();
        for (const owner of this.decisions.values()) {
            for (const evidence of owner.values()) for (const id of evidence.keys()) accounted.add(id);
        }
        for (const node of this.index.nodes) {
            if (node.parent !== null && !accounted.has(node.id)) {
                const parent = this.index.nodes[node.parent];
                this.decision(parent, 'unknown', node, 'unsupported', 'opaque');
            }
        }
        const dispositions: (ItemDisposition | undefined)[] = [];
        for (const node of this.index.nodes) {
            dispositions[node.id] = this.result.items.get(node.id)?.disposition ??
                (node.parent === null ? undefined : dispositions[node.parent]);
        }
        for (const owner of this.decisions.values()) {
            for (const evidence of owner.values()) {
                [...evidence.entries()].sort(([a], [b]) => a - b).forEach(([, decision], index) => {
                    const values = [...decision.values];
                    values[3] = index;
                    const scope = dispositions[(values[4] ?? values[1]) as number];
                    if (values[5] === 'exact' && scope && scope !== 'normalized') {
                        values[5] = scope === 'unsupported' ? 'unsupported' : 'compatibility';
                    }
                    this.result.decisions.push(row(decision.table, ...values));
                });
            }
        }
        for (const [id, item] of this.result.items) {
            if (item.duplicate === null) continue;
            const canonical = this.result.items.get(item.duplicate);
            const witness = this.decisions.get(id)?.get('alias')?.get(id);
            if (!canonical || canonical.kind !== item.kind || canonical.disposition !== 'normalized' ||
                canonical.duplicate !== null || witness?.values[8] !== item.duplicate) throw new Error('Invalid historical duplicate witness');
        }
        return this.result;
    }
}

import type { SqlRow } from '../databaseOwner';
import type { PracticeAttempt } from '../../types/practice';
import { bindableText, type RepositoryDatabase } from './commandProtocol';
import { count, text } from './practiceSql';
import { readRevision, revisionNumber } from './receiptEvidence';

const roots = {
    x01: { target: 'x01_matches', kind: 'x01-match', live: `SELECT m.id,m.status,
        EXISTS (SELECT 1 FROM x01_workspace w WHERE w.match_id=m.id) AS active FROM x01_matches m ORDER BY m.created_at DESC,m.id` },
    classic: { target: 'classic_sessions', kind: 'classic-session', live: 'SELECT id,history_position FROM classic_sessions ORDER BY history_position' },
    'standard-practice': { target: 'practice_sessions', kind: 'practice-session',
        live: 'SELECT id,history_position FROM practice_sessions WHERE history_position IS NOT NULL ORDER BY history_position' },
} as const;
export type HistoricalDomain = keyof typeof roots;
type RootTarget = typeof roots[HistoricalDomain]['target'];

export interface SourceOccurrence {
    archiveId: string;
    nodeId: number;
    parentNode: number | null;
    siblingIndex: number;
    valueRange: readonly [number, number];
}

export type HistoricalMember =
    | { kind: 'normalized'; id: string; position?: number; origin?: SourceOccurrence }
    | { kind: 'compatibility'; position: number; origin: SourceOccurrence };

export interface HistoricalMembership {
    revision: number;
    members: HistoricalMember[];
    /** Active imported X01 roots without original matches-array membership. */
    activeOutsideHistory: { id: string; origin: SourceOccurrence }[];
}

export interface EvidenceCoverage { source: number; classified: number; excluded: number }

/** Each supplied fact requires evidence at its cited source occurrence. */
export type CompatibilityRecord =
    | { kind: 'x01-aggregate'; origin: SourceOccurrence; visits: readonly {
        source: SourceOccurrence; total?: number; attemptedTotal?: number; observedDarts?: number;
        landings?: readonly { position: number; score: number; segment: number; multiplier: number }[];
        checkout?: 'legacy-reported' | 'verified-double-out';
        eligibility?: { creditedScore: boolean; dartCount: boolean; landings: boolean; legacyCheckout: boolean; doubleOut: boolean };
    }[]; coverage?: EvidenceCoverage }
    | { kind: 'classic-aggregate'; origin: SourceOccurrence; verifiedResultNodes: readonly SourceOccurrence[];
        maximum?: number; reportedWinner?: string; sessionDarts?: number; sessionBestStreak?: number; coverage?: EvidenceCoverage }
    | { kind: 'standard-replay-prefix'; origin: SourceOccurrence; payloadVersion: 1 | 2; rulesRevision: 1;
        verifiedAttemptNodes: readonly SourceOccurrence[]; firstExcluded?: SourceOccurrence;
        attempts?: readonly PracticeAttempt[]; detailedLandings?: number; coverage?: EvidenceCoverage }
    | { kind: 'opaque'; origin: SourceOccurrence };

export function historyBindingKey(id: string): Uint8Array {
    const encoded = JSON.stringify([id]);
    const key = new Uint8Array(encoded.length * 2);
    const view = new DataView(key.buffer);
    for (let index = 0; index < encoded.length; index++) view.setUint16(index * 2, encoded.charCodeAt(index), true);
    return key;
}

function boundId(value: unknown) {
    if (!(value instanceof Uint8Array) || value.length < 2 || value.length > 65536 || value.length % 2 !== 0) {
        throw new Error('Invalid historical root key');
    }
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    let encoded = '';
    for (let index = 0; index < value.length; index += 2) encoded += String.fromCharCode(view.getUint16(index, true));
    const tuple: unknown = JSON.parse(encoded);
    if (!Array.isArray(tuple) || tuple.length !== 1 || JSON.stringify(tuple) !== encoded) throw new Error('Invalid historical root tuple');
    return bindableText(tuple[0], 'Historical root ID');
}

export function reservedHistoryRoot(target: RootTarget, id: string, imported: boolean) {
    return imported
        ? { kind: 'first', sql: `SELECT b.node_id FROM historical_authority a JOIN historical_binding b ON b.archive_id=a.archive_id
            WHERE a.phase='active' AND b.target=? AND b.target_key=?`, params: [target, historyBindingKey(id)] } as const
        : { kind: 'first', sql: 'SELECT NULL WHERE 0' } as const;
}

function occurrence(row: SqlRow): SourceOccurrence {
    return {
        archiveId: text(row, 'archive_id'), nodeId: count(row.node_id, 'source node'),
        parentNode: row.parent_node === null ? null : count(row.parent_node, 'source parent'),
        siblingIndex: count(row.sibling_index, 'source index'),
        valueRange: [count(row.value_start, 'source start'), count(row.value_end, 'source end')],
    };
}

const sourceRoots = `FROM historical_authority a
    JOIN historical_item i ON i.archive_id=a.archive_id
    JOIN historical_source_node n ON n.archive_id=i.archive_id AND n.node_id=i.node_id
    LEFT JOIN historical_source_node p ON p.archive_id=n.archive_id AND p.node_id=n.parent_node
    LEFT JOIN historical_binding b ON b.archive_id=i.archive_id AND b.node_id=i.node_id AND b.target=?
    WHERE a.phase='active' AND (i.kind=? OR b.target_key IS NOT NULL)`;

export function createHistoricalReads(database: RepositoryDatabase) {
    return {
        async readHistoricalMembership(domain: HistoricalDomain): Promise<HistoricalMembership> {
            const { target, kind, live } = roots[domain];
            const [revision, rows, sources] = await database.transaction([
                readRevision, { kind: 'all', sql: live },
                { kind: 'all', sql: 'SELECT n.*, i.kind, i.disposition, b.target_key, p.value_kind AS parent_kind ' + sourceRoots
                    + ' ORDER BY n.node_id', params: [target, kind] },
            ]);
            const origins = new Map<string, { origin: SourceOccurrence; position?: number }>();
            const positioned: HistoricalMember[] = [];
            for (const row of sources) {
                if (row.disposition === 'duplicate') continue;
                const origin = occurrence(row);
                const position = row.kind === kind && row.parent_kind === 'array' && row.key_start === null && row.name_occurrence === null
                    ? origin.siblingIndex + 1 : undefined;
                if (row.disposition === 'normalized' && row.target_key !== null) {
                    origins.set(boundId(row.target_key), { origin, position });
                } else if (row.disposition === 'compatibility' && row.target_key === null && position !== undefined) {
                    positioned.push({ kind: 'compatibility', position, origin });
                }
            }
            const unpositioned: HistoricalMember[] = [];
            const activeOutsideHistory: HistoricalMembership['activeOutsideHistory'] = [];
            for (const row of rows) {
                const id = text(row, 'id');
                const source = origins.get(id);
                const position = domain === 'x01' ? source?.position : count(row.history_position, 'history position', 1);
                if (domain === 'x01' && source && position === undefined && row.active === 1) {
                    activeOutsideHistory.push({ id, origin: source.origin });
                    continue;
                }
                const member: HistoricalMember = { kind: 'normalized', id, position, origin: source?.origin };
                (position === undefined ? unpositioned : positioned).push(member);
            }
            positioned.sort((left, right) => left.position! - right.position!);
            if (positioned.some((member, index) => index > 0 && member.position === positioned[index - 1].position)) {
                throw new Error('Conflicting historical membership positions');
            }
            return { revision: revisionNumber(revision), members: [...positioned, ...unpositioned], activeOutsideHistory };
        },
        async readCompatibilityEvidence(archiveId: string, nodeId: number) {
            const params = [bindableText(archiveId, 'Archive ID'), count(nodeId, 'source node', 0, 249999)];
            const [node, decisions] = await database.transaction([
                { kind: 'first', sql: `SELECT n.*, i.kind, m.mapping_version FROM historical_item i
                    JOIN historical_source_node n USING (archive_id,node_id) JOIN historical_import_manifest m USING (archive_id)
                    JOIN historical_authority a USING (archive_id)
                    WHERE a.phase='active' AND i.archive_id=? AND i.node_id=? AND i.disposition='compatibility'`, params },
                { kind: 'all', sql: `SELECT d.* FROM historical_field_decision d JOIN historical_authority a USING (archive_id)
                    WHERE a.phase='active' AND d.archive_id=? AND d.item_node=? ORDER BY d.field_code,d.evidence_index`, params },
            ]);
            return node ? { origin: occurrence(node), kind: text(node, 'kind'), mappingVersion: count(node.mapping_version, 'mapping version', 1),
                decisions: decisions.map(row => ({
                    fieldCode: count(row.field_code, 'field code', 1, 65535), evidenceIndex: count(row.evidence_index, 'evidence index'),
                    ruleCode: count(row.rule_code, 'rule code', 1, 65535), disposition: text(row, 'disposition'),
                    evidenceState: text(row, 'evidence_state'),
                    valueNode: row.value_node === null ? null : count(row.value_node, 'value node'),
                    witnessNode: row.witness_node === null ? null : count(row.witness_node, 'witness node'),
                })) } : null;
        },
    };
}

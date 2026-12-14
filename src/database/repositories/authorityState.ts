import type { FirstRequest, GuardedRunRequest, SqlRow } from '../databaseOwner';
import { isAuthorityEpoch } from './canonicalReceipt';

export interface CertifiedImport {
    readonly archiveId: string;
    readonly authorityEpoch: string;
    readonly reconciliationId: string;
    readonly manifestDigest: string; // lowercase hex from independent verification
}
export type AuthorityContext =
    | { readonly kind: 'isolated-legacy'; readonly schemaVersion: 2 | 3 | 4 | 5 }
    | { readonly kind: 'private-staging' }
    | { readonly kind: 'prepared-import' }
    | {
        readonly kind: 'fresh';
        readonly epoch: string;
        readonly schemaCookie: number;
        readonly lease: {
            isCurrent(): boolean;
            pendingGuard(commandId: string, expectedRevision: number, content: string): GuardedRunRequest;
        };
    }
    | {
        readonly kind: 'imported';
        readonly manifest: CertifiedImport;
        readonly lease: {
            isCurrent(): boolean;
            /** Must check a durable writer token in the same SQL write transaction. */
            writeGuard(): GuardedRunRequest;
        };
    };

export class AuthorityQuarantine extends Error {
    constructor(readonly reason: 'authority' | 'epoch' | 'pre-baseline' | 'receipt' | 'pending', readonly cause?: unknown) {
        super('Gameplay authority evidence quarantined: ' + reason);
        this.name = 'AuthorityQuarantine';
    }
}

export const importedAuthorityRead = { kind: 'first', sql: `SELECT
    (SELECT user_version FROM pragma_user_version) AS user_version,
    (SELECT phase FROM historical_authority) AS phase,
    (SELECT count(*) FROM historical_import_manifest) AS manifest_count,
    EXISTS (SELECT 1 FROM historical_archive) AS has_archive,
    m.archive_id, m.authority_epoch, m.reconciliation_id, lower(hex(m.manifest_digest)) AS manifest_digest,
    m.baseline_revision
    FROM (SELECT 1) seed LEFT JOIN historical_authority a ON a.singleton=1
    LEFT JOIN historical_import_manifest m ON m.archive_id=a.archive_id` } as const;

const noHistoricalTables = "NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('historical_authority','historical_import_manifest','historical_archive'))";
const isolatedPreImport = 'EXISTS (SELECT 1 FROM pragma_user_version WHERE user_version = ?) AND ' + noHistoricalTables;
const isolatedSchema005 = "EXISTS (SELECT 1 FROM pragma_user_version WHERE user_version=5) AND NOT EXISTS (SELECT 1 FROM historical_authority) AND NOT EXISTS (SELECT 1 FROM historical_import_manifest) AND NOT EXISTS (SELECT 1 FROM historical_archive)";

const historicalTables = ['historical_authority', 'historical_import_manifest', 'historical_archive',
    'historical_archive_chunk', 'historical_source_node', 'historical_item', 'historical_binding', 'historical_field_decision'];
export const freshAuthorityPredicate = `EXISTS (SELECT 1 FROM pragma_user_version WHERE user_version=6)
    AND EXISTS (SELECT 1 FROM pragma_schema_version WHERE schema_version=?)
    AND EXISTS (SELECT 1 FROM game_store_identity WHERE singleton=1 AND authority_epoch=?)
    AND ${historicalTables.map(table => `NOT EXISTS (SELECT 1 FROM ${table})`).join(' AND ')}`;

export function freshAuthorityRead(schemaCookie: number, epoch: string) {
    return { kind: 'first', sql: 'SELECT ' + freshAuthorityPredicate + ' AS fresh', params: [schemaCookie, epoch] } satisfies FirstRequest;
}

export function readAuthority(context: AuthorityContext): FirstRequest {
    if (context.kind === 'fresh') return freshAuthorityRead(context.schemaCookie, context.epoch);
    if (context.kind === 'isolated-legacy' && context.schemaVersion < 5) {
        return { kind: 'first', sql: 'SELECT ' + isolatedPreImport + ' AS legacy', params: [context.schemaVersion] };
    }
    return importedAuthorityRead;
}

export function certifiedBaseline(manifest: CertifiedImport, row: SqlRow | null, revision: number): number {
    const baseline = row?.baseline_revision;
    if (row?.user_version === 5 && row.archive_id === manifest.archiveId && row.authority_epoch === manifest.authorityEpoch
        && isAuthorityEpoch(manifest.authorityEpoch) && row.reconciliation_id === manifest.reconciliationId
        && row.manifest_digest === manifest.manifestDigest && typeof baseline === 'number' && Number.isSafeInteger(baseline)
        && baseline >= 1 && baseline < Number.MAX_SAFE_INTEGER && baseline <= revision) return baseline;
    throw new AuthorityQuarantine('authority');
}

export function requireAuthority(context: AuthorityContext, row: SqlRow | null, revision: number): { floor: number; epoch?: string } {
    if (context.kind === 'fresh' && row?.fresh === 1 && isAuthorityEpoch(context.epoch) && context.lease.isCurrent()) {
        return { floor: 0, epoch: context.epoch };
    }
    if (context.kind === 'isolated-legacy') {
        const allowed = context.schemaVersion < 5 ? row?.legacy === 1
            : row?.user_version === 5 && row.phase === null && row.manifest_count === 0 && row.has_archive === 0;
        if (allowed) return { floor: 0 };
    }
    if (context.kind === 'imported' && row?.phase === 'active' && context.lease.isCurrent()) {
        return { floor: certifiedBaseline(context.manifest, row, revision), epoch: context.manifest.authorityEpoch };
    }
    throw new AuthorityQuarantine('authority');
}

export function authorityWritePredicate(context: AuthorityContext) {
    if (context.kind === 'fresh') {
        if (!context.lease.isCurrent()) throw new AuthorityQuarantine('authority');
        return { sql: freshAuthorityPredicate, params: [context.schemaCookie, context.epoch] };
    }
    if (context.kind === 'isolated-legacy') {
        return context.schemaVersion < 5
            ? { sql: isolatedPreImport, params: [context.schemaVersion] }
            : { sql: isolatedSchema005, params: [] };
    }
    if (context.kind !== 'imported' || !context.lease.isCurrent()) throw new AuthorityQuarantine('authority');
    const { archiveId, authorityEpoch, reconciliationId, manifestDigest } = context.manifest;
    return { sql: `EXISTS (
        SELECT 1 FROM historical_authority a JOIN historical_import_manifest m ON a.archive_id=m.archive_id
        WHERE a.singleton=1 AND a.phase='active' AND m.archive_id=? AND m.authority_epoch=?
            AND m.reconciliation_id=? AND lower(hex(m.manifest_digest))=?
            AND m.baseline_revision BETWEEN 1 AND game_revision.revision
    ) AND EXISTS (SELECT 1 FROM pragma_user_version WHERE user_version=5)`, params: [archiveId, authorityEpoch, reconciliationId, manifestDigest] };
}

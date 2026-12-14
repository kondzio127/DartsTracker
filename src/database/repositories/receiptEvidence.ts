import type { SqlRow } from '../databaseOwner';
import { canonicalReceipt } from './canonicalReceipt';
import { AuthorityQuarantine, readAuthority, requireAuthority, type AuthorityContext } from './authorityState';

export interface ReceiptContinuity {
    readonly connection: object;
    readonly dataVersion: number;
    readonly schemaCookie: number;
    readonly totalChanges: number;
}

export function sameReceiptContinuity(left: ReceiptContinuity, right: ReceiptContinuity) {
    return left.connection === right.connection && left.dataVersion === right.dataVersion
        && left.schemaCookie === right.schemaCookie && left.totalChanges === right.totalChanges;
}

export class ReceiptContinuityChangedError extends Error {
    constructor() { super('SQLite writer continuity changed since receipt verification'); }
}

export const readRevision = { kind: 'first', sql: 'SELECT revision FROM game_revision WHERE id = 1' } as const;

export function revisionNumber(row: SqlRow | null): number {
    const revision = row?.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('Missing or invalid game revision');
    }
    return revision;
}

export function validateReceipt(row: SqlRow, revision: number, floor: number, epoch?: string) {
    const { command_id: id, command_content: content, committed_revision: slot } = row;
    if (typeof id !== 'string' || !id.trim() || /[\u0000\uD800-\uDFFF]/u.test(id)
        || typeof content !== 'string' || typeof slot !== 'number' || !Number.isSafeInteger(slot)
        || slot <= floor || slot > revision || canonicalReceipt(content, epoch).expectedRevision !== slot - 1) {
        throw new Error('Invalid receipt identity or slot');
    }
    return { id, content, slot };
}

type EpochAuthority = Extract<AuthorityContext, { kind: 'imported' | 'fresh' }>;
interface ReceiptScan {
    getFirstAsync<T>(sql: string, params?: (string | number)[]): Promise<T | null>;
    getAllAsync<T>(sql: string, params: number[]): Promise<T[]>;
}

/** Called only in a single owner-held read transaction pinned by the revision read. */
export async function scanEpochReceipts(db: ReceiptScan, context: EpochAuthority) {
    const revision = revisionNumber(await db.getFirstAsync<SqlRow>(readRevision.sql));
    const authority = readAuthority(context);
    const { floor, epoch } = requireAuthority(context, await db.getFirstAsync<SqlRow>(authority.sql,
        context.kind === 'fresh' ? [context.schemaCookie, context.epoch] : undefined), revision);
    const base = context.kind === 'fresh' ? `SELECT command_id, command_content, committed_revision, acknowledged,
        EXISTS (SELECT 1 FROM pending_game_command p WHERE p.command_id=r.command_id
            AND p.expected_revision+1=r.committed_revision AND p.sealed_receipt_id IS NULL) AS unresolved
        FROM command_receipts r` : 'SELECT command_id, command_content, committed_revision FROM command_receipts';
    const pageSize = 512;
    let previous = floor;
    let cursor: number | undefined;
    try {
        for (;;) {
            const rows: SqlRow[] = await db.getAllAsync(base + (cursor === undefined ? '' : ' WHERE committed_revision > ?')
                + ' ORDER BY committed_revision LIMIT ?', cursor === undefined ? [pageSize] : [cursor, pageSize]);
            for (const row of rows) {
                if (context.kind === 'fresh' && row.acknowledged !== 1 && !(row.acknowledged === 0 && row.unresolved === 1)) {
                    throw new Error('Unacknowledged receipt has no unresolved pending command');
                }
                const { slot } = validateReceipt(row, revision, floor, epoch);
                if (slot !== previous + 1) throw new Error('Missing receipt slot ' + (previous + 1));
                previous = slot;
                cursor = slot;
            }
            if (rows.length < pageSize) break;
        }
        if (previous !== revision) throw new Error('Receipt interval ends before the game revision');
    } catch (error) { throw new AuthorityQuarantine('receipt', error); }
    if (!context.lease.isCurrent()) throw new AuthorityQuarantine('authority');
    return { revision, floor };
}

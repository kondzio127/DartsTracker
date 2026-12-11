import type { SqlRow } from '../databaseOwner';
import { canonicalReceipt } from './canonicalReceipt';
import { AuthorityQuarantine, importedAuthorityRead, requireAuthority, type AuthorityContext } from './authorityState';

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

type Imported = Extract<AuthorityContext, { kind: 'imported' }>;
interface ReceiptScan {
    getFirstAsync<T>(sql: string): Promise<T | null>;
    getAllAsync<T>(sql: string, params: number[]): Promise<T[]>;
}

/** Called only in a single owner-held read transaction pinned by the revision read. */
export async function scanImportedReceipts(db: ReceiptScan, context: Imported) {
    const revision = revisionNumber(await db.getFirstAsync<SqlRow>(readRevision.sql));
    const { floor, epoch } = requireAuthority(context, await db.getFirstAsync<SqlRow>(importedAuthorityRead.sql), revision);
    const base = 'SELECT command_id, command_content, committed_revision FROM command_receipts';
    const pageSize = 512;
    let previous = floor;
    let cursor: number | undefined;
    try {
        for (;;) {
            const rows: SqlRow[] = await db.getAllAsync(base + (cursor === undefined ? '' : ' WHERE committed_revision > ?')
                + ' ORDER BY committed_revision LIMIT ?', cursor === undefined ? [pageSize] : [cursor, pageSize]);
            for (const row of rows) {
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

import type { MigrationDatabase } from '../migrations';
import type { SqlRow } from '../databaseOwner';
import { readRevision, revisionNumber, validateReceipt } from '../repositories/receiptEvidence';
import { classicPlayReads, decodeClassicWorkspace } from '../repositories/classicWorkspace';

/** The migration runner invokes this step on its private connection. */
export async function backfillClassicWinningUndo(db: MigrationDatabase): Promise<void> {
    const [headRead, membersRead, frameRead, resultsRead] = classicPlayReads;
    const head = await db.getFirstAsync<SqlRow>(headRead.sql);
    if (!head || head.completed_session_id === null) return;
    const revision = revisionNumber(await db.getFirstAsync<SqlRow>(readRevision.sql));
    const { workspace } = decodeClassicWorkspace(revision, head, await db.getAllAsync<SqlRow>(membersRead.sql),
        await db.getFirstAsync<SqlRow>(frameRead.sql), await db.getAllAsync<SqlRow>(resultsRead.sql), true);
    if (!workspace?.completedSessionId) throw new Error('Invalid completed Classic workspace');
    const { workspaceId, inputRevision, playerId, dartSlot } = workspace.context;
    // The old writer recorded its winning dart and result ID in the receipt at this exact revision.
    const receipt = (await db.getAllAsync<SqlRow>('SELECT * FROM command_receipts WHERE committed_revision IN (SELECT input_revision FROM classic_workspace)'))[0];
    if (!receipt) throw new Error('Missing Classic winning receipt during migration');
    const { content } = validateReceipt(receipt, revision, 0);
    const [, namespace, operation, expected, mutation] = JSON.parse(content);
    const [context, hit, resultId, finish] = mutation;
    if (namespace !== 'classic' || operation !== 'dart' || context.workspaceId !== workspaceId
        || context.playerId !== playerId || context.dartSlot !== dartSlot || context.inputRevision > expected
        || hit !== true || resultId !== workspace.completedSessionId || finish !== head.result_finish) {
        throw new Error('Classic winning receipt does not prove the previous result linkage');
    }
    const result = await db.runAsync('INSERT INTO classic_winning_undo VALUES (?,?,?)',
        [workspaceId, inputRevision, workspace.completedSessionId]);
    if (result.changes !== 1) throw new Error('Could not backfill the Classic winning link');
}

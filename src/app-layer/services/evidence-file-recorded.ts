/**
 * What follows the commit of an evidence file's record, whichever way the file
 * was uploaded: the lists forget what they had, and the text goes to the index.
 *
 * @module app-layer/services/evidence-file-recorded
 */
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { runInTenantContext } from '@/lib/db-context';
import { enqueueKnowledgeIndexForFiles } from '../jobs/knowledge-index-enqueue';
import type { RequestContext } from '../types';

/** What follows the commit of an uploaded file's record. Safe to repeat. */
export async function afterEvidenceFileRecorded(ctx: RequestContext, fileRecordId: string, linkedToControls: boolean): Promise<void> {
    // List-cache invalidation — same pair as createEvidence(): a new
    // Evidence row should appear in the evidence list immediately,
    // and if linked to a control the control's evidence-count is now
    // stale too. Without these bumps the list cache returns the
    // pre-upload view for up to 60s (TTL), and the e2e
    // upload-then-verify flow times out waiting for the new row.
    await bumpEntityCacheVersion(ctx, 'evidence');
    if (linkedToControls) await bumpEntityCacheVersion(ctx, 'control');
    // Into the knowledge index, in the parser's nightly window (document
    // parsing Phase 2.1).
    await enqueueKnowledgeIndexForFiles(ctx, [fileRecordId], 'parser-window');
}

/** The same, for a job that comes back to a record it has already made. Safe to repeat. */
export async function afterEvidenceRecorded(ctx: RequestContext, evidenceId: string, linkedToControls: boolean): Promise<void> {
    const row = await runInTenantContext(ctx, (db) => db.evidence.findFirst({
        where: { id: evidenceId, tenantId: ctx.tenantId },
        select: { fileRecordId: true },
    }));
    if (row?.fileRecordId) await afterEvidenceFileRecorded(ctx, row.fileRecordId, linkedToControls);
}

/** What follows the commit of a replacement. Safe to repeat. */
export async function afterEvidenceFileReplaced(ctx: RequestContext, file: { id: string; previousFileRecordId: string | null }): Promise<void> {
    await bumpEntityCacheVersion(ctx, 'evidence');
    // Re-index on replacement (document parsing Phase 2.4): the replaced file
    // leaves the index now (`REPLACED`), and the new one enters it in the
    // parser's window.
    await enqueueKnowledgeIndexForFiles(ctx, [file.previousFileRecordId], 'now');
    await enqueueKnowledgeIndexForFiles(ctx, [file.id], 'parser-window');
}

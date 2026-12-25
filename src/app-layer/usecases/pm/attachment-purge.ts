/**
 * The nightly attachment purge of one workspace (Islestone module A31a;
 * Islestone's `attachment-purge.ts`, sub-phase 4.4a, same licensor; its owner
 * decisions 462 and 463), run by the `pm-attachment-purge` job as the
 * workspace's system user:
 *
 *   1. held files nobody allowed, checked more than 30 days ago, lose their
 *      attachments;
 *   2. attachments removed more than 30 days ago are deleted for good;
 *   3. stored files no attachment names (these, and those of purged items) are
 *      deleted, the usage row locked first and lowered by their bytes. The
 *      trigger queues their objects, which the sweep deletes.
 *
 * One counts-only `FILES_REMOVED` when anything went.
 */
import { logEvent } from '@/app-layer/events/audit';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { ATTACHMENT_PURGE_DAYS, HELD_FILE_DAYS } from '@/lib/pm/files/config';

import { usageAfterRemoval } from './file-check';

const DAY_MS = 86_400_000;
/** At most this many pages of each step a run; the next night goes on. */
const MAX_PAGES = 200;

export interface AttachmentPurgeOutcome {
    heldAttachments: number;
    removedAttachments: number;
    files: number;
    bytes: number;
}

/** Run one step a page at a time until a page finds nothing. */
async function inPages(step: () => Promise<number>): Promise<number> {
    let total = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
        // guardrail-allow: n+1 — a batched drain: each pass is one bounded read and one delete, in its own transaction.
        const n = await step();
        if (n === 0) break;
        total += n;
    }
    return total;
}

export async function purgeWorkspaceAttachments(ctx: RequestContext, now: Date = new Date()): Promise<AttachmentPurgeOutcome> {
    const heldBefore = new Date(now.getTime() - HELD_FILE_DAYS * DAY_MS);
    const removedBefore = new Date(now.getTime() - ATTACHMENT_PURGE_DAYS * DAY_MS);
    let bytes = 0;
    const heldAttachments = await inPages(() => runInPmContext(ctx, async (db) => FileRepository.deleteAttachmentsOfFiles(db, ctx, await FileRepository.lockHeldFilesBefore(db, ctx, heldBefore))));
    const removedAttachments = await inPages(() => runInPmContext(ctx, (db) => FileRepository.purgeRemovedAttachments(db, ctx, removedBefore)));
    const files = await inPages(() =>
        runInPmContext(ctx, async (db) => {
            const usage = await FileRepository.lockUsage(db, ctx);
            const deleted = await FileRepository.deleteUnattachedFiles(db, ctx, await FileRepository.lockUnattachedFiles(db, ctx));
            await FileRepository.setUsage(db, ctx, usageAfterRemoval(usage, deleted));
            bytes += deleted.reduce((sum, row) => sum + Number(row.byteCount), 0);
            return deleted.length;
        }),
    );
    const out: AttachmentPurgeOutcome = { heldAttachments, removedAttachments, files, bytes };
    if (files + heldAttachments + removedAttachments > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'FILES_REMOVED',
                entityType: 'StoredFile',
                entityId: ctx.tenantId,
                details: `Removed ${files} file(s) and ${removedAttachments + heldAttachments} attachment(s)`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: files, model: 'StoredFile', graceDays: ATTACHMENT_PURGE_DAYS },
                metadata: { ...out, windowDays: ATTACHMENT_PURGE_DAYS, heldFileDays: HELD_FILE_DAYS },
            }),
        );
    }
    return out;
}

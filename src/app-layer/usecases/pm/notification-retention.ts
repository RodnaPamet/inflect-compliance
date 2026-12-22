/**
 * The PM module's nightly retention of its own bells, for one workspace
 * (Islestone module A12g; Islestone's `notification-retention.ts`, sub-phase
 * 2.7c, same licensor; its owner decision 135), run by the
 * `pm-notification-purge` job as the workspace's system user.
 *
 * Deletes the rows marked Done more than `BELL_DONE_RETENTION_DAYS` ago, and
 * the read ones read more than `BELL_READ_RETENTION_DAYS` ago. An unread row
 * still in the Inbox is kept however old, so nothing a person has not seen is
 * lost. Only the module's own rows: Platform has no rule for the others, and
 * this one is not theirs.
 *
 * Bounded batches, each in its own transaction; one counts-only
 * `NOTIFICATIONS_PURGED` a run, never a row's text.
 */
import { logEvent } from '@/app-layer/events/audit';
import { PmInboxRepository } from '@/app-layer/repositories/pm/PmInboxRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';

export const BELL_DONE_RETENTION_DAYS = 90;
export const BELL_READ_RETENTION_DAYS = 180;
/** Rows a transaction deletes, and the transactions of one run; the next night goes on. */
const BATCH = 2_000;
const MAX_BATCHES = 50;
const DAY_MS = 86_400_000;

export async function purgeWorkspaceBells(ctx: RequestContext, now: Date = new Date(), batch = BATCH): Promise<{ purged: number }> {
    const cut = {
        doneBefore: new Date(now.getTime() - BELL_DONE_RETENTION_DAYS * DAY_MS),
        readBefore: new Date(now.getTime() - BELL_READ_RETENTION_DAYS * DAY_MS),
    };
    let purged = 0;
    for (let pass = 0; pass < MAX_BATCHES; pass++) {
        // guardrail-allow: n+1 — a batched drain: one bounded read and one delete a pass, in its own transaction.
        const deleted = await runInPmContext(ctx, (db) => PmInboxRepository.purgeExpired(db, ctx, cut, batch));
        purged += deleted;
        if (deleted < batch) break;
    }
    if (purged > 0) {
        await runInPmContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'NOTIFICATIONS_PURGED',
                entityType: 'Notification',
                entityId: ctx.tenantId,
                details: `Purged ${purged} notification(s) past retention`,
                detailsJson: { category: 'data_lifecycle', operation: 'purged', recordCount: purged, model: 'Notification', reason: 'done or read past the retention window', graceDays: BELL_DONE_RETENTION_DAYS },
                metadata: { purged, doneDays: BELL_DONE_RETENTION_DAYS, readDays: BELL_READ_RETENTION_DAYS },
            }),
        );
    }
    return { purged };
}

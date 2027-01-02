/**
 * The bells of the company papers list (Inflect Business P38): a paper is
 * overdue, and papers were handed to you because their owner left.
 *
 * The task engine's own reminders (`./task-due`) already ring a week before, a
 * day before and on the day. They say nothing once the day has passed, and a
 * missed renewal is exactly what nobody is then looking at, so this tells the
 * paper's owner and the workspace's Owners.
 *
 * `createMany` with `skipDuplicates`, as every bell here: a repeat is absorbed
 * by the unique dedupe key and never aborts the transaction.
 */
import type { PrismaClient } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { STOCK_NOTIFICATIONS, recordLabel, stockNotificationText } from '@/lib/notifications/stock-notifications';

type Db = PrismaTx | Pick<PrismaClient, 'notification' | 'tenant'>;

/** One bell for everything handed over at once, never one a paper. */
export async function notifyPapersHandedOver(
    db: Db,
    { tenantId, userId, count, requestId }: { tenantId: string; userId: string; count: number; requestId: string },
): Promise<void> {
    const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { slug: true } });
    if (!tenant) return;
    await db.notification.createMany({
        data: [{
            tenantId,
            userId,
            type: 'GENERAL',
            title: STOCK_NOTIFICATIONS.COMPANY_PAPERS_YOURS.title,
            message: stockNotificationText('COMPANY_PAPERS_YOURS', { number: String(count) }),
            linkUrl: `/t/${tenant.slug}/company-papers`,
            dedupeKey: `${tenantId}:COMPANY_PAPERS_YOURS:${userId}:${new Date().toISOString().slice(0, 10)}:${requestId}`,
        }],
        skipDuplicates: true,
    });
}

/** One paper past its day. `step` is the notice it has reached (`overdueStep`). Returns how many bells are new. */
export async function notifyPaperOverdue(
    db: Db,
    paper: { tenantId: string; tenantSlug: string; taskId: string; title: string; key: string | null; dueDay: string; step: number },
    userIds: readonly string[],
): Promise<number> {
    if (userIds.length === 0) return 0;
    const message = stockNotificationText('COMPANY_PAPER_OVERDUE', { label: recordLabel(paper.title, paper.key), date: paper.dueDay });
    const { count } = await db.notification.createMany({
        data: userIds.map((userId) => ({
            tenantId: paper.tenantId,
            userId,
            type: 'GENERAL' as const,
            title: STOCK_NOTIFICATIONS.COMPANY_PAPER_OVERDUE.title,
            message,
            linkUrl: `/t/${paper.tenantSlug}/tasks/${paper.taskId}`,
            dedupeKey: `${paper.tenantId}:COMPANY_PAPER_OVERDUE:${paper.taskId}:${userId}:${paper.dueDay}:${paper.step}`,
        })),
        skipDuplicates: true,
    });
    return count;
}

/**
 * Papers of a running list that nothing would ever say are late: no open task,
 * or no date. One bell for all of them, again when which ones they are changes
 * and once a month while they stay.
 */
export async function notifyPapersNotWatched(
    db: Db,
    list: { tenantId: string; tenantSlug: string; papers: readonly string[]; today: string },
    userIds: readonly string[],
): Promise<number> {
    if (userIds.length === 0 || list.papers.length === 0) return 0;
    const which = [...list.papers].sort().join(',');
    const { count } = await db.notification.createMany({
        data: userIds.map((userId) => ({
            tenantId: list.tenantId,
            userId,
            type: 'GENERAL' as const,
            title: STOCK_NOTIFICATIONS.COMPANY_PAPERS_NOT_WATCHED.title,
            message: stockNotificationText('COMPANY_PAPERS_NOT_WATCHED', { number: String(list.papers.length) }),
            linkUrl: `/t/${list.tenantSlug}/company-papers`,
            dedupeKey: `${list.tenantId}:COMPANY_PAPERS_NOT_WATCHED:${userId}:${list.today.slice(0, 7)}:${which}`,
        })),
        skipDuplicates: true,
    });
    return count;
}

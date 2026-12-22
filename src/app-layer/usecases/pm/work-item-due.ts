/**
 * The morning's due reminders of one workspace (Islestone module A12c;
 * Islestone's `src/app-layer/jobs/work-item-due-notification.ts`, same
 * licensor), run by the `pm-work-item-due` job as the workspace's system
 * user, which acts for nobody.
 *
 * The open items due in seven days, tomorrow or today, "today" being the date
 * in `NOTIFICATIONS_TZ` when the job runs, in pages of 500 keyed on
 * `(dueDate, id)`, each page's reminders in one write. Its assignee and the
 * person it waits on are reminded (Islestone's owner decision 137), once when
 * they are the same person, each while they may see the project
 * (`remindDue`, `./bells.ts`). A run made twice, and a change that rang the
 * same window the same day, write nothing new.
 *
 * The review steps Islestone's job also reminds arrive with the reviews.
 */
import { dueDatesRemindedOn } from '@/app-layer/domain/pm/work-item-due';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { dueToday, remindDue } from './bells';

/** Items read and reminded in one transaction. */
export const DUE_REMINDER_PAGE = 500;

export async function remindWorkspaceDueItems(ctx: RequestContext, now: Date = new Date(), pageSize = DUE_REMINDER_PAGE): Promise<{ items: number; reminders: number }> {
    const today = dueToday(now);
    const dueDates = dueDatesRemindedOn(today);
    const result = { items: 0, reminders: 0 };
    let after: { dueDate: Date; id: string } | null = null;
    for (;;) {
        const from: typeof after = after;
        // guardrail-allow: n+1 — one bounded page a pass, its reminders in one write.
        const page = await runInPmContext(ctx, async (db) => {
            const items = await WorkItemRepository.dueCandidates(db, ctx, dueDates, from, pageSize);
            return { items, reminders: await remindDue(db, ctx, items, today) };
        });
        result.items += page.items.length;
        result.reminders += page.reminders;
        const last = page.items.at(-1);
        if (page.items.length < pageSize || !last?.dueDate) return result;
        after = { dueDate: last.dueDate, id: last.id };
    }
}

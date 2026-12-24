/**
 * The morning's due reminders of one workspace (Islestone module A12c, its reviews A13c;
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
 * Then the reviews: whoever is still asked in an open step due today, on the
 * next working day, or before today, once each (Islestone's owner decision
 * 161). "Today" and "the next working day" are those of the item's team's
 * working calendar, else the workspace's, in that calendar's zone
 * (`resolveWorkingCalendars`), as the step's due day was counted.
 */
import { epochDayToDate, todayIn, workingDaysAfter } from '@/app-layer/domain/pm/schedule/calendar';
import { dueDatesRemindedOn, reviewDueWindowOn } from '@/app-layer/domain/pm/work-item-due';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext } from '@/lib/pm/db-context';

import { dueToday, remindDue, remindReviewsDue } from './bells';
import { resolveWorkingCalendars, type ResolvedCalendar } from './working-calendar';

/** Items, or reviewers, read and reminded in one transaction. */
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

/** Remind the workspace's reviewers of the steps still waiting for them. `reviewers`: how many were asked by the latest window's day. */
export async function remindWorkspaceDueReviews(ctx: RequestContext, now: Date = new Date(), pageSize = DUE_REMINDER_PAGE): Promise<{ reviewers: number; reminders: number }> {
    const calendars = await runInPmContext(ctx, (db) => resolveWorkingCalendars(db, ctx));
    const daysOf = (calendar: ResolvedCalendar) => {
        const today = todayIn(calendar.timeZone, todayClock(calendar.timeZone, now));
        return { today: epochDayToDate(today), next: epochDayToDate(workingDaysAfter(calendar.compiled, today, 1)) };
    };
    const days = new Map(calendars.all().map((calendar) => [calendar.id, daysOf(calendar)]));
    const latest = new Date(Math.max(...[...days.values()].map((d) => d.next.getTime())));
    const result = { reviewers: 0, reminders: 0 };
    let after: string | null = null;
    for (;;) {
        const from: string | null = after;
        // guardrail-allow: n+1 — one bounded page a pass, its reminders in one write.
        const page = await runInPmContext(ctx, async (db) => {
            const rows = await ReviewRepository.dueReviewCandidates(db, ctx, latest, from, pageSize);
            const due = rows.flatMap((row) => {
                const { today, next } = days.get(calendars.forTeam(row.workItem.teamId).id)!;
                const window = row.step.dueOn && reviewDueWindowOn(row.step.dueOn, today, next);
                return window ? [{ row, window }] : [];
            });
            return { rows, reminders: await remindReviewsDue(db, ctx, due) };
        });
        result.reviewers += page.rows.length;
        result.reminders += page.reminders;
        const last = page.rows.at(-1);
        if (page.rows.length < pageSize || !last) return result;
        after = last.id;
    }
}

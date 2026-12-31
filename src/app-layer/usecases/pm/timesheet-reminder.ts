/**
 * The Monday reminder to submit last week's time, for one workspace (Islestone
 * module A20d; Islestone's `timesheet-reminder.ts`, sub-phase 3.4c, same
 * licensor; its owner decision 276), run by the `pm-timesheet-reminder` job as
 * the workspace's system user. It writes bells only, never time or a timesheet
 * (decision 278).
 *
 * While timesheets need approval, every active member who may still record
 * time, recorded finished time dated in the week before this one and has not
 * submitted it gets one `PM_TIMESHEET_REMINDER`, under their own preference.
 * A returned or withdrawn week is reminded of too: it is not submitted.
 *
 * The nightly dispatch enqueues the job every morning, since a module's jobs
 * have an hour and no weekday; on any day but a Monday in `NOTIFICATIONS_TZ` it
 * reads nothing.
 */
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { TimesheetRepository } from '@/app-layer/repositories/pm/TimesheetRepository';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { addDays, dateKeyOf, dateOnlyValue, weekStartOf } from '@/lib/pm/time/week';

import { dueToday, remindToSubmit } from './bells';

/** The people one workspace's reminder reads, at most (a bound far above any team). */
const REMINDER_PEOPLE_MAX = 5_000;

/** Remind one workspace's people of last week, on a Monday. `reminded`: how many bells were new. */
export async function remindWorkspaceToSubmit(ctx: RequestContext, now: Date = new Date()): Promise<{ reminded: number }> {
    const today = dateKeyOf(dueToday(now));
    if (weekStartOf(today) !== today) return { reminded: 0 };
    const weekStart = addDays(today, -7);
    return runInPmContext(ctx, async (db) => {
        if (!(await TimesheetRepository.settings(db, ctx))?.approvalRequired) return { reminded: 0 };
        const trackers = await PmMemberRepository.holdersOf(db, ctx, null, (p) => p.pm_time.track, REMINDER_PEOPLE_MAX);
        const from = dateOnlyValue(weekStart);
        const recorded = await TimeEntryRepository.whoRecordedIn(db, ctx, trackers, from, dateOnlyValue(addDays(weekStart, 6)));
        const submitted = await TimesheetRepository.submittedFor(db, ctx, from, recorded);
        return { reminded: await remindToSubmit(db, ctx, recorded.filter((id) => !submitted.has(id)), weekStart) };
    });
}

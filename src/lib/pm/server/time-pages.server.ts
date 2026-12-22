/**
 * What My time reads on the server (Islestone module A19d; Islestone's
 * `time-pages.server.ts`, sub-phase 3.4b, same licensor): the request context
 * (`getTenantCtx`: membership, the workspace MFA gate and the module gate the
 * API asks), `pm_time.track`, and today's date in `NOTIFICATIONS_TZ` through
 * the module's clock seam, the week the page opens on when the address names
 * none. Anybody who records no time gets a 404. The page for whoever approves
 * weeks, and the totals, arrive with A20.
 */
import { getTenantCtx } from '@/app-layer/context';
import { assertCanTrackTime } from '@/app-layer/policies/pm/time';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { isCalendarDate } from '@/lib/pm/clock';
import { dateKeyOf, weekStartOf } from '@/lib/pm/time/week';

import { orNotFound } from './work-item-pages.server';

export async function myTimePageContext(tenantSlug: string, week: string | string[] | undefined): Promise<{ today: string; weekStart: string }> {
    return orNotFound(async () => {
        await assertCanTrackTime(await getTenantCtx({ tenantSlug }));
        const today = dateKeyOf(cycleToday());
        const asked = typeof week === 'string' && isCalendarDate(week) ? week : today;
        return { today, weekStart: weekStartOf(asked) };
    });
}

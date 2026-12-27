/**
 * What the time pages read on the server (Islestone modules A19d and A20c;
 * Islestone's `time-pages.server.ts`, sub-phases 3.4b to 3.4d, same licensor):
 * the request context (`getTenantCtx`: membership, the workspace MFA gate and
 * the module gate the API asks), which of the pages the person is offered
 * (`timeAffordances`), and today's date in `NOTIFICATIONS_TZ` through the
 * module's clock seam. A person a page is not for gets a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { assertCanApproveTime, assertCanReadOwnTime, assertCanViewTime, timeAffordances } from '@/app-layer/policies/pm/time';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { listProjects } from '@/app-layer/usecases/pm/project';
import { isCalendarDate } from '@/lib/pm/clock';
import type { TimeAffordances } from '@/lib/pm/time/timesheets';
import { dateKeyOf, weekStartOf } from '@/lib/pm/time/week';

import { orNotFound } from './work-item-pages.server';

/**
 * My time (`pm_time.track`): the week the address names, else this one. While
 * the module may only be read, whoever sees time has theirs here to read. At any
 * other time a person who only sees others' has no week here, so the module's Time
 * entry takes them on to Time totals.
 */
export async function myTimePageContext(tenantSlug: string, week: string | string[] | undefined): Promise<{ affordances: TimeAffordances; today: string; weekStart: string }> {
    const ctx = await orNotFound(() => getTenantCtx({ tenantSlug }));
    const affordances = timeAffordances(ctx);
    if (!affordances.track && affordances.view) (await import('next/navigation')).redirect(`/t/${tenantSlug}/pm/time/totals`);
    return orNotFound(async () => {
        await assertCanReadOwnTime(ctx);
        const today = dateKeyOf(cycleToday());
        const asked = typeof week === 'string' && isCalendarDate(week) ? week : today;
        return { affordances, today, weekStart: weekStartOf(asked) };
    });
}

/** Timesheets: whoever approves weeks (`pm_time.approve`, Islestone's decision 269). */
export async function timesheetsPageContext(tenantSlug: string): Promise<{ affordances: TimeAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        await assertCanApproveTime(ctx);
        return { affordances: timeAffordances(ctx) };
    });
}

/**
 * Time totals (`pm_time.view`, Islestone's decision 266), with the live projects
 * the reader sees, archived ones included, for the filter; time in a deleted
 * project still counts while no project is picked.
 */
export async function timeTotalsPageContext(tenantSlug: string): Promise<{ affordances: TimeAffordances; today: string; projects: Array<{ id: string; name: string; keyPrefix: string }> }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        await assertCanViewTime(ctx);
        const projects = (await listProjects(ctx, { includeArchived: true })).map((p) => ({ id: p.id, name: p.name, keyPrefix: p.keyPrefix }));
        return { affordances: timeAffordances(ctx), today: dateKeyOf(cycleToday()), projects };
    });
}

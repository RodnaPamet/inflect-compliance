/**
 * Who does what with calendar sync in the PM module (Islestone module A18a;
 * Islestone's `calendar-sync.policies.ts`, sub-phase 3.3b, same licensor; its
 * ADR 0011 §5 and owner decisions 234 and 235), on the module's keys (the
 * module map, section 5):
 *
 *   - the workspace's switch: `pm_integrations.manage` (the module's Owners and
 *     Admins, decision 234);
 *   - connecting, listing and disconnecting one's own calendar:
 *     `pm_work_items.view` (decision 235; Viewers included, as a read-only
 *     feed; a Guest holds neither), as the signed-in person: a calendar is a
 *     person's own, never an API key's or an agent's.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

type Viewer = Pick<RequestContext, 'appPermissions'>;

/** The workspace's switch (Settings, Calendar sync). */
export const mayManageCalendarSync = (ctx: Viewer) => holdsPmKey(ctx, 'pm_integrations', 'manage');
/** Have a calendar of one's own connected. */
export const mayConnectCalendar = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'view');
/** A connection is a read-only feed for a member who may not edit work items (decision 235). */
export const calendarFeedIsReadOnly = (ctx: Viewer) => !holdsPmKey(ctx, 'pm_work_items', 'edit');

/** The module gate and `pm_integrations.manage`, a refusal audited. */
export const assertCanManageCalendarSync = (ctx: RequestContext) => assertPm(ctx, ['pm_integrations', 'manage'], 'TenantCalendarSettings', ctx.tenantId);

/** The module gate, `pm_work_items.view`, then a person, each refusal audited. */
export async function assertCanConnectCalendar(ctx: RequestContext): Promise<void> {
    await assertPm(ctx, ['pm_work_items', 'view'], 'CalendarConnection');
    if (!isPersonContext(ctx)) await refusePm(ctx, 'CalendarConnection', '-', 'NOT_A_PERSON', 'A calendar is connected by the signed-in person, never by an API key, an agent or a job.');
}

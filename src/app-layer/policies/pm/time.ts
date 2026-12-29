/**
 * Who may record, see and decide time in the PM module (Islestone modules A19c and A20;
 * Islestone's `time.policies.ts`, same licensor; its owner decisions 265, 266
 * and 278), on the module's keys (the module map, section 5):
 *
 *   - `pm_time.view`: other people's time on the items one can see;
 *   - `pm_time.track`: one's own entries and week. Either key reads the week, so
 *     it can be read while the module may only be read and this one is off;
 *   - `pm_time.approve`: any member's week, and deciding it, never one's own (A20a);
 *   - `pm_time.rates`: money: every rate and amount, one's own time included
 *     (Islestone's decision 274, A20b).
 *
 * The module's Owners and Admins hold all four, Members `view` and `track`,
 * Viewers `view`. The keys come from the person's role in the module (owner
 * decision 802).
 *
 * Time is a person's own statement (decision 278): recording it, submitting a
 * week and deciding one also ask for a signed-in person, never an API key, an
 * agent or a job (`isPersonContext`).
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, mayOnlyReadPm, refusePm } from '@/app-layer/usecases/pm/policy';
import type { TimeAffordances } from '@/lib/pm/time/timesheets';

export type TimeViewer = Pick<RequestContext, 'appPermissions'>;
type OwnTimeReader = Pick<RequestContext, 'appPermissions' | 'readOnlyModules'>;

/** Other people's time on items the caller can see (decision 266). */
export const mayViewTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'view');
/** One's own entries and week. */
export const mayTrackTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'track');
/** Read any member's week, and decide it. */
export const mayApproveTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'approve');

/** Whether the caller may add, change and delete their own entries: the key, as a person. */
export const mayRecordTime = (ctx: RequestContext) => mayTrackTime(ctx) && isPersonContext(ctx);

/** The module gate, and the key to record time or to see everyone's: one's own week. A refusal is audited for want of `pm_time.track`. */
export const assertCanReadOwnTime = (ctx: RequestContext) => (mayViewTime(ctx) ? assertCanViewTime(ctx) : assertCanTrackTime(ctx));

/**
 * Whether the caller is offered a week of their own: whoever records time. While
 * the module may only be read nobody can, and whoever sees time may have.
 */
export const hasOwnWeek = (ctx: OwnTimeReader) => mayTrackTime(ctx) || (mayOnlyReadPm(ctx) && mayViewTime(ctx));

/** The module gate and `pm_time.track`, a refusal audited. */
export const assertCanTrackTime = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_time', 'track'], 'TimeEntry', id);

/** The gate of every write: the module, `pm_time.track`, then a person (decisions 265 and 278), each refusal audited. */
export async function assertCanRecordTime(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanTrackTime(ctx, id);
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, 'TimeEntry', id, 'NOT_A_PERSON', 'Time is recorded by the signed-in person, never by an API key, an agent or a job.');
    }
}

/** Whether the caller may approve, return and reopen other people's weeks: the key, as a person. */
export const mayDecideTime = (ctx: RequestContext) => mayApproveTime(ctx) && isPersonContext(ctx);

/** The module gate and `pm_time.approve`, a refusal audited (the approver's reads). */
export const assertCanApproveTime = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_time', 'approve'], 'Timesheet', id);

/** The gate of a decision: the module, `pm_time.approve`, then a person (decisions 269 and 278), each refusal audited. */
export async function assertCanDecideTime(ctx: RequestContext, id: string): Promise<void> {
    await assertCanApproveTime(ctx, id);
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, 'Timesheet', id, 'NOT_A_PERSON', 'A timesheet is decided by a signed-in person, never by an API key, an agent or a job.');
    }
}

/** Read and set the billable rates, and see amounts (decision 274). */
export const mayManageRates = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'rates');
/** The module gate and `pm_time.rates`, a refusal audited: every read and write of a rate. */
export const assertCanManageRates = (ctx: RequestContext) => assertPm(ctx, ['pm_time', 'rates'], 'BillableRate');
/** The module gate and `pm_time.view`, a refusal audited (Time totals). */
export const assertCanViewTime = (ctx: RequestContext) => assertPm(ctx, ['pm_time', 'view'], 'TimeEntry');

/** Which of the time pages a person is offered (A20c): asked on the server, passed to the tabs. */
export const timeAffordances = (ctx: OwnTimeReader): TimeAffordances => ({ track: hasOwnWeek(ctx), approve: mayApproveTime(ctx), view: mayViewTime(ctx) });

/** Read the time tracking settings: whoever sees time. Every role that may change them holds the key. */
export const assertCanReadTimeSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_time', 'view'], 'TenantTimeSettings', ctx.tenantId);

/** Change the time tracking settings (decision 268: the module's Owners and Admins). */
export const assertCanManageTimeSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'TenantTimeSettings', ctx.tenantId);
export const mayManageTimeSettings = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_admin', 'manage');

/**
 * Who may record and see time in the PM module (Islestone module A19c;
 * Islestone's `time.policies.ts`, same licensor; its owner decisions 265, 266
 * and 278), on the module's keys (the module map, section 5):
 *
 *   - `pm_time.view`: other people's time on the items one can see;
 *   - `pm_time.track`: one's own entries and week;
 *   - `pm_time.approve`: any member's week (deciding it is A20's);
 *   - `pm_time.rates`: money, A20's.
 *
 * The module's Owners and Admins hold all four, Members `view` and `track`,
 * Viewers `view`. The keys come from the person's role in the module (owner
 * decision 802).
 *
 * Time is a person's own statement (decision 278): recording also asks for a
 * signed-in person, never an API key, an agent or a job (`isPersonContext`).
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

export type TimeViewer = Pick<RequestContext, 'appPermissions'>;

/** Other people's time on items the caller can see (decision 266). */
export const mayViewTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'view');
/** One's own entries and week. */
export const mayTrackTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'track');
/** Read any member's week. */
export const mayApproveTime = (ctx: TimeViewer) => holdsPmKey(ctx, 'pm_time', 'approve');

/** Whether the caller may add, change and delete their own entries: the key, as a person. */
export const mayRecordTime = (ctx: RequestContext) => mayTrackTime(ctx) && isPersonContext(ctx);

/** The module gate and `pm_time.track`, a refusal audited. */
export const assertCanTrackTime = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_time', 'track'], 'TimeEntry', id);

/** The gate of every write: the module, `pm_time.track`, then a person (decisions 265 and 278), each refusal audited. */
export async function assertCanRecordTime(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanTrackTime(ctx, id);
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, 'TimeEntry', id, 'NOT_A_PERSON', 'Time is recorded by the signed-in person, never by an API key, an agent or a job.');
    }
}

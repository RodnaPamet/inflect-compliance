/**
 * Who sees and changes capacity and time off in the PM module (Islestone module
 * A21; Islestone's `workload.policies.ts`, same licensor; its owner decisions
 * 287, 288 and 298), on the module's keys (the module map, section 5):
 *
 *   - `pm_workload.view`: the Workload page, everyone's capacity, time-off
 *     dates and hours;
 *   - `pm_workload.time_off`: one's own time off;
 *   - `pm_workload.manage`: the workspace's default, anyone's capacity, anyone's
 *     time off, and every time-off type.
 *
 * The module's Owners and Admins hold all three, Members and Viewers `view` and
 * `time_off`, a Guest nothing. Writes are a signed-in person's only (never an
 * API key, an agent or a job), and so is reading a time-off type: "Sick" is
 * health data (decision 287), shown to the person themselves and to holders of
 * `pm_workload.manage`.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, pmGate, refusePm } from '@/app-layer/usecases/pm/policy';
import type { WorkloadAffordances } from '@/lib/pm/workload/types';

export type WorkloadViewer = Pick<RequestContext, 'appPermissions'>;

/** The record a refusal names in the audit log. */
type WorkloadEntity = 'TenantWorkloadSettings' | 'MemberCapacity' | 'TimeOff';

/** The Workload page and every read of capacity and time-off dates and hours. */
export const mayViewWorkload = (ctx: WorkloadViewer) => holdsPmKey(ctx, 'pm_workload', 'view');
/** The workspace's default, anyone's capacity and time off. */
export const mayManageWorkload = (ctx: WorkloadViewer) => holdsPmKey(ctx, 'pm_workload', 'manage');
/** Record, change and remove one's own time off (decision 288: Viewers too): the key, as a person. */
export const mayRecordOwnTimeOff = (ctx: RequestContext) => holdsPmKey(ctx, 'pm_workload', 'time_off') && isPersonContext(ctx);

/**
 * Whether the caller may read the TYPE of `userId`'s time off (decision 287):
 * the person themselves, or a holder of `pm_workload.manage`, signed in.
 */
export function mayReadTimeOffType(ctx: RequestContext, userId: string): boolean {
    return isPersonContext(ctx) && (ctx.userId === userId || mayManageWorkload(ctx));
}

/** What the Workload pages offer the caller (asked on the server; never in a component). */
export const workloadAffordances = (ctx: RequestContext): WorkloadAffordances => ({
    view: mayViewWorkload(ctx),
    recordOwnTimeOff: mayRecordOwnTimeOff(ctx),
    manage: mayManageWorkload(ctx) && isPersonContext(ctx),
});

/** The module gate and `pm_workload.view`, a refusal audited. */
export const assertCanViewWorkload = (ctx: RequestContext, entity: WorkloadEntity = 'MemberCapacity') => assertPm(ctx, ['pm_workload', 'view'], entity);
/** The module gate and `pm_workload.manage`, a refusal audited (the settings page's members). */
export const assertCanManageWorkload = (ctx: RequestContext, entity: WorkloadEntity = 'MemberCapacity', id = '-') => assertPm(ctx, ['pm_workload', 'manage'], entity, id);

async function assertPerson(ctx: RequestContext, entity: WorkloadEntity, id: string): Promise<void> {
    if (!isPersonContext(ctx)) await refusePm(ctx, entity, id, 'NOT_A_PERSON', 'Capacity and time off are written by the signed-in person, never by an API key, an agent or a job.');
}

/** The gate of every write of a default or a capacity: the module, `pm_workload.manage`, then a person, each refusal audited. */
export async function assertCanSetCapacity(ctx: RequestContext, entity: WorkloadEntity = 'MemberCapacity', id = '-'): Promise<void> {
    await assertCanManageWorkload(ctx, entity, id);
    await assertPerson(ctx, entity, id);
}

/**
 * The gate of every write of `userId`'s time off (decision 288): one's own
 * under `pm_workload.time_off`, another member's only with
 * `pm_workload.manage`, always as a person; each refusal audited.
 */
export async function assertCanWriteTimeOff(ctx: RequestContext, userId: string): Promise<void> {
    if (userId === ctx.userId) {
        await assertPm(ctx, ['pm_workload', 'time_off'], 'TimeOff', userId);
    } else {
        await pmGate(ctx);
        if (!mayManageWorkload(ctx)) await refusePm(ctx, 'TimeOff', userId, 'PM_WORKLOAD_MANAGE_REQUIRED', "Another member's time off is recorded by whoever manages workload.");
    }
    await assertPerson(ctx, 'TimeOff', userId);
}

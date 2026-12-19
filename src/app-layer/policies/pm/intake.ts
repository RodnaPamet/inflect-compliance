/**
 * Gates for the PM module's intake (Islestone module A8; Islestone's
 * `intake.policies.ts`, sub-phase 2.6a, same licensor; its owner decision 92).
 *
 * `pm_intake.view` reads requests (they hold outsiders' personal data from
 * A9), `pm_intake.triage` accepts, declines, merges, snoozes, moves and
 * reopens them, `pm_intake.manage` turns a project's intake on or off, builds
 * its forms and sets its notify list. Accepting also needs
 * `pm_work_items.create`. Sending a request through an internal form needs
 * only to see the project (`pm_projects.view`).
 *
 * Each key is the person's role in the module (owner decision 802). Each gate
 * is a predicate (`may…`, for a page that offers the act) and an assertion
 * that asks the module gate first and writes `AUTHZ_DENIED` on a refusal
 * (`assertPm`), so the pages offer exactly the writes the usecases admit
 * (`intakeAffordances`, read on the server).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey } from '@/app-layer/usecases/pm/policy';
import type { IntakeAffordances } from '@/lib/pm/intake/types';

type Viewer = Pick<RequestContext, 'appPermissions'>;

export const mayReadIntake = (ctx: Viewer) => holdsPmKey(ctx, 'pm_intake', 'view');
export const mayTriageIntake = (ctx: Viewer) => mayReadIntake(ctx) && holdsPmKey(ctx, 'pm_intake', 'triage');
export const mayManageIntake = (ctx: Viewer) => holdsPmKey(ctx, 'pm_intake', 'manage');
/** Accepting creates a work item: the create key. */
export const mayCreateItemsOnAccept = (ctx: Viewer) => holdsPmKey(ctx, 'pm_work_items', 'create');
/** Send a request through an internal form: anyone who sees projects. */
export const maySendInternalRequests = (ctx: Viewer) => holdsPmKey(ctx, 'pm_projects', 'view');

export function intakeAffordances(ctx: Viewer): IntakeAffordances {
    return {
        view: mayReadIntake(ctx),
        triage: mayTriageIntake(ctx),
        createItems: mayCreateItemsOnAccept(ctx),
        manage: mayManageIntake(ctx),
    };
}

export const assertCanReadIntake = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_intake', 'view'], 'IntakeRequest', id);

export async function assertCanTriageIntake(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanReadIntake(ctx, id);
    await assertPm(ctx, ['pm_intake', 'triage'], 'IntakeRequest', id);
}

export async function assertCanAcceptIntake(ctx: RequestContext, id = '-'): Promise<void> {
    await assertCanTriageIntake(ctx, id);
    await assertPm(ctx, ['pm_work_items', 'create'], 'IntakeRequest', id);
}

export const assertCanManageIntake = (ctx: RequestContext, id = '-') => assertPm(ctx, ['pm_intake', 'manage'], 'ProjectIntake', id);
export const assertCanSendInternalRequests = (ctx: RequestContext) => assertPm(ctx, ['pm_projects', 'view'], 'IntakeRequest');

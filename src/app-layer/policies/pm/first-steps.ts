/**
 * Whom My Work shows which first step (Islestone module 8.2). A step is offered
 * only to somebody who may do it, asked with the very predicate of the act, so a
 * step never leads to a refusal.
 *
 * The card is for people who do the work here: whoever may create no work item
 * (the module's VIEWER and GUEST, and everybody while the module is read-only)
 * is offered nothing, also not the view a Viewer could save.
 *
 * Bringing people in is the Platform's act, not the module's: the members' page
 * and its invitations ask `admin.members`, so the step asks that key too.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, refusePm } from '@/app-layer/usecases/pm/policy';
import { FIRST_STEPS, type FirstStepId } from '@/lib/pm/first-steps/types';
import { isPmImportsOpen } from '@/lib/pm/import/switch';

import { mayImport } from './import';
import { maySaveSavedView } from './saved-view';
import { mayArchiveProject, mayCreateProject, mayManageWorkConfig } from './work-config';
import { mayCreateWorkItem } from './work-item';

const MAY: Readonly<Record<FirstStepId, (ctx: RequestContext) => boolean>> = {
    project: mayCreateProject,
    item: mayCreateWorkItem,
    people: (ctx) => ctx.appPermissions.admin.members,
    import: (ctx) => isPmImportsOpen() && mayImport(ctx),
    view: (ctx) => maySaveSavedView(ctx, 'PERSONAL'),
};

/** The steps this person is shown, in order; none for whoever creates no work items. */
export function firstStepsFor(ctx: RequestContext): FirstStepId[] {
    return mayCreateWorkItem(ctx) ? FIRST_STEPS.filter((id) => MAY[id](ctx)) : [];
}

/**
 * Who may make the sample project: it brings a project, a team of its own with
 * its workflow, and a cycle, so it asks what each of those asks; and it asks to
 * delete a project, so that nobody makes a sample they could not remove. That is
 * the module's Owners and Admins. A person asks for it, never a key, an agent or
 * an automation: it is there to be looked at.
 */
export const mayMakeSampleProject = (ctx: RequestContext): boolean =>
    isPersonContext(ctx) && mayCreateProject(ctx) && mayManageWorkConfig(ctx) && mayArchiveProject(ctx);

export async function assertCanMakeSampleProject(ctx: RequestContext): Promise<void> {
    await assertPm(ctx, ['pm_admin', 'manage'], 'Project');
    await assertPm(ctx, ['pm_projects', 'create'], 'Project');
    await assertPm(ctx, ['pm_projects', 'archive'], 'Project');
    if (!isPersonContext(ctx)) {
        await refusePm(ctx, 'Project', '-', 'NOT_A_PERSON', 'A sample project is made by the signed-in person, not by an API key, an agent or an automation.');
    }
}

/** Closing the card is the person's own act, so whoever is in the module may. */
export const assertCanCloseFirstSteps = (ctx: RequestContext) => assertPm(ctx, ['pm', 'view'], 'FirstStepsEnd', ctx.userId);

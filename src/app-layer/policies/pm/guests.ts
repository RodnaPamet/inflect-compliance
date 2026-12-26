/**
 * Who lets people of other companies into a project (Islestone module 8.4g; plan 4.4).
 *
 *   - THE SWITCH, whether the workspace has guests at all and which levels a project may
 *     give, is the module's Owners' (`pm_admin.guests`, which nobody else holds). Its
 *     page is read by whoever reads the module's settings (`pm_admin.view`).
 *   - INVITING, changing a level and ending access is for whoever decides who sees a
 *     project (`pm_projects.manage_members`: Owners and Admins) and sees this one. A
 *     Member who put themselves in a private project may put colleagues in it, and still
 *     lets in nobody from outside.
 *   - Everybody of the workspace who sees the project is told who its guests are.
 *
 * Only a signed-in person does any of it: an API key, an agent and a job never open a
 * door to the outside, whoever made them. Each refusal is audited.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';
import type { PmPermissionSet } from '@/lib/modules/pm/contract/roles';

async function assertPerson(ctx: RequestContext, entity: string, id: string): Promise<void> {
    if (!isPersonContext(ctx)) await refusePm(ctx, entity, id, 'NOT_A_PERSON', 'Guests are managed by a signed-in person, never by an API key, an agent or a job.');
}

/** Changing who is a guest of a project. Whether the caller sees the project is asked as it is read. */
export async function assertCanManageGuests(ctx: RequestContext, projectId: string): Promise<void> {
    await assertPm(ctx, ['pm_projects', 'manage_members'], 'Project', projectId);
    await assertPerson(ctx, 'Project', projectId);
}

/** The same question for what is being drawn: nothing refused, nothing audited. */
export const mayManageGuests = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_projects', 'manage_members') && isPersonContext(ctx);

/** Whether these keys of a role let a guest into a project its holder sees: asked of whoever sent an invitation, when it is accepted. */
export const letsGuestsIn = (p: PmPermissionSet): boolean => p.pm_projects.manage_members;

export const assertCanReadGuestSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantGuestSettings', ctx.tenantId);

/** Turning guests on for the workspace, or off, and saying which levels they may get. */
export async function assertCanChangeGuestSettings(ctx: RequestContext): Promise<void> {
    await assertPm(ctx, ['pm_admin', 'guests'], 'TenantGuestSettings', ctx.tenantId);
    await assertPerson(ctx, 'TenantGuestSettings', ctx.tenantId);
}

export const mayChangeGuestSettings = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_admin', 'guests') && isPersonContext(ctx);

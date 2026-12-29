/**
 * Who keeps the firms of a workspace (Islestone module 8.4h).
 *
 *   - MAKING, RENAMING AND RETIRING one, and saying who is from it, is for whoever lets
 *     people of other companies in (`pm_projects.manage_members`, Owners and Admins, and a
 *     signed-in person: `policies/pm/guests.ts`), because it is done while somebody is
 *     invited. `pm_admin.guests`, the switch that lets guests in at all, is the Owners' and
 *     opens a door; a firm opens none.
 *   - THE PAGE of them is read by whoever reads the module's settings (`pm_admin.view`).
 *   - THEIR NAMES are known to everybody of the workspace who may read its work: they are
 *     offered beside people in "Waiting on". A guest is told the firms of the people they
 *     see and the one an item they see waits on, and never which others there are.
 *   - AN ITEM is said to wait on a firm by whoever may change it, but never by a guest, who
 *     may not end such a wait either: it is what the workspace says about their own company,
 *     and its figures count the time. They answer in a comment.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

export const assertCanReadFirms = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'Firm', ctx.tenantId);

export async function assertCanManageFirms(ctx: RequestContext, firmId?: string): Promise<void> {
    await assertPm(ctx, ['pm_projects', 'manage_members'], 'Firm', firmId ?? ctx.tenantId);
    if (!isPersonContext(ctx)) await refusePm(ctx, 'Firm', firmId ?? ctx.tenantId, 'NOT_A_PERSON', 'Firms are managed by a signed-in person, never by an API key, an agent or a job.');
}

export const mayManageFirms = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_projects', 'manage_members') && isPersonContext(ctx);

/** Whether the caller is one who may say that an item waits on a firm, or that it does so no more; the item's own key is asked beside it. */
export const namesFirms = (ctx: Pick<RequestContext, 'projectGuest'>): boolean => !ctx.projectGuest;

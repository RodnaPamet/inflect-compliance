/**
 * Who may show something of a workspace to anyone with a link (Islestone module 8.4e).
 *
 *   - THE SWITCH, whether the workspace has public links at all, is the module's Owners'
 *     (`pm_admin.public_links`, which nobody else holds). Its page, with the list of what
 *     is public now, is read by whoever reads the module's settings (`pm_admin.view`).
 *   - A LINK is made and ended by whoever decides who sees a project
 *     (`pm_projects.manage_members`: Owners and Admins), who also reads what it shows.
 *     The owner has not been asked whether Members may; until then they may not.
 *   - Everybody who may open the project or the page is told that it has a link.
 *
 * Only a signed-in person makes or ends one: an API key, an agent and a job never open a
 * door to the outside, whoever made them. Each refusal is audited.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { PublicLinkSubject } from '@/app-layer/repositories/pm/PublicLinkRepository';
import type { RequestContext } from '@/app-layer/types';
import { assertPm, holdsPmKey, refusePm } from '@/app-layer/usecases/pm/policy';

const ofProject = (of: PublicLinkSubject): of is { readonly projectId: string } => 'projectId' in of;

async function assertPerson(ctx: RequestContext, id: string): Promise<void> {
    if (!isPersonContext(ctx)) await refusePm(ctx, 'PublicLink', id, 'NOT_A_PERSON', 'Public links are managed by a signed-in person, never by an API key, an agent or a job.');
}

/** The module gate and the key that reads what a link shows. */
export async function assertCanReadSubject(ctx: RequestContext, of: PublicLinkSubject): Promise<void> {
    if (ofProject(of)) await assertPm(ctx, ['pm_projects', 'view'], 'Project', of.projectId);
    else await assertPm(ctx, ['pm_pages', 'view'], 'Page', of.pageId);
}

/** Making a link to something, and ending it. */
export async function assertCanShareWithAnyone(ctx: RequestContext, of: PublicLinkSubject): Promise<void> {
    await assertCanReadSubject(ctx, of);
    const id = ofProject(of) ? of.projectId : of.pageId;
    await assertPm(ctx, ['pm_projects', 'manage_members'], 'PublicLink', id);
    await assertPerson(ctx, id);
}

/** The same question for a page that is being drawn: nothing refused, nothing audited. */
export const mayShareWithAnyone = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_projects', 'manage_members') && isPersonContext(ctx);

export const assertCanReadPublicLinks = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantPublicLinkSettings', ctx.tenantId);

/** Turning public links on for the workspace, or off. */
export async function assertCanSwitchPublicLinks(ctx: RequestContext): Promise<void> {
    await assertPm(ctx, ['pm_admin', 'public_links'], 'TenantPublicLinkSettings', ctx.tenantId);
    await assertPerson(ctx, ctx.tenantId);
}

export const maySwitchPublicLinks = (ctx: RequestContext): boolean => holdsPmKey(ctx, 'pm_admin', 'public_links') && isPersonContext(ctx);

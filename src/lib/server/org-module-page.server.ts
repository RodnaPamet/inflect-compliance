/**
 * The server half of a granted module's organization page (Inflect Business
 * P01.4), shared by every module's `layout.tsx` and `page.tsx` under
 * `/org/[orgSlug]/<root>`.
 *
 * The layout asks `orgModulePageRefusal` on every render: an organization
 * that holds no workspace using the module goes back to its own home, as the
 * edge sends it. The edge only knows whether ANY workspace anywhere holds the
 * module; this is the organization's own answer.
 */
import { getOrgCtx } from '@/app-layer/context';
import type { OrgContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { orgHoldsModule, orgModuleWorkspaces, type OrgModuleWorkspace } from './org-modules.server';

/** Where to send the viewer instead, or null when the page may render. */
export async function orgModulePageRefusal(orgSlug: string, module: GrantedModuleId): Promise<string | null> {
    const ctx = await getOrgCtx({ orgSlug });
    return (await orgHoldsModule(ctx.organizationId, module)) ? null : `/org/${encodeURIComponent(orgSlug)}`;
}

/** The workspaces the page lists for this viewer. */
export async function orgModulePageWorkspaces(orgSlug: string, module: GrantedModuleId): Promise<OrgModuleWorkspace[]> {
    const ctx: OrgContext = await getOrgCtx({ orgSlug });
    return orgModuleWorkspaces(ctx, module);
}

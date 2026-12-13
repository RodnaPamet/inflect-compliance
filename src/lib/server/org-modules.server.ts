/**
 * Which granted modules an organization holds, and which of its workspaces a
 * person opens a module in (Inflect Business P01.4).
 *
 * Until P02 builds organization grants (U26: an organization is granted a
 * module, inherited by its workspaces, and a workspace may opt out), the grant
 * source is per workspace (`src/lib/modules/tenant-modules.ts`). So an
 * organization holds a module when at least one of its live workspaces does,
 * asked of that one reader for each workspace. P02 swaps the source here and
 * nowhere else.
 *
 * With no workspace named for any module (production today), nothing is read
 * from the database: every organization holds nothing.
 */
import prisma from '@/lib/prisma';
import { isOrgAdminTier } from '@/lib/org-roles';
import { GRANTED_MODULES, type GrantedModuleId, type HeldModuleFlags } from '@/lib/modules/gate';
import { moduleNamesAnyWorkspace, tenantHoldsModule } from '@/lib/modules/tenant-modules';

/** More live workspaces than any organization runs; a larger one holds nothing it cannot read. */
const ORG_WORKSPACE_READ_CAP = 500;

interface OrgWorkspaceRow {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
}

async function liveWorkspaces(organizationId: string): Promise<OrgWorkspaceRow[]> {
    return prisma.tenant.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, slug: true, name: true },
        orderBy: { createdAt: 'asc' },
        take: ORG_WORKSPACE_READ_CAP,
    });
}

/** The granted modules the organization holds, in registry order. */
export async function orgGrantedModules(organizationId: string): Promise<GrantedModuleId[]> {
    const named = GRANTED_MODULES.filter(moduleNamesAnyWorkspace);
    if (named.length === 0) return [];
    const workspaces = await liveWorkspaces(organizationId);
    return named.filter((m) => workspaces.some((w) => tenantHoldsModule(m, w.slug)));
}

/** The same answer, in the shape the organization's context carries. */
export async function orgModuleFlags(organizationId: string): Promise<HeldModuleFlags> {
    const held = await orgGrantedModules(organizationId);
    return { crm: held.includes('CRM'), erp: held.includes('ERP') };
}

/** Whether the organization holds `module`. */
export async function orgHoldsModule(organizationId: string, module: GrantedModuleId): Promise<boolean> {
    return (await orgGrantedModules(organizationId)).includes(module);
}

export interface OrgModuleWorkspace {
    readonly slug: string;
    readonly name: string;
}

/**
 * The organization's workspaces holding `module` that this person can open:
 * every one to an organization admin or owner (each holds a membership in
 * every workspace of the organization), otherwise only those where they hold
 * an ACTIVE membership of their own, as the organization's workspace list
 * shows a reader.
 */
export async function orgModuleWorkspaces(
    viewer: { readonly organizationId: string; readonly userId: string; readonly orgRole: string },
    module: GrantedModuleId,
): Promise<OrgModuleWorkspace[]> {
    if (!moduleNamesAnyWorkspace(module)) return [];
    const holding = (await liveWorkspaces(viewer.organizationId)).filter((w) => tenantHoldsModule(module, w.slug));
    if (holding.length === 0) return [];
    let open = holding;
    if (!isOrgAdminTier(viewer.orgRole)) {
        const memberships = await prisma.tenantMembership.findMany({
            where: { userId: viewer.userId, status: 'ACTIVE', tenantId: { in: holding.map((w) => w.id) } },
            select: { tenantId: true },
            take: holding.length,
        });
        const memberOf = new Set(memberships.map((m) => m.tenantId));
        open = holding.filter((w) => memberOf.has(w.id));
    }
    return open.map((w) => ({ slug: w.slug, name: w.name }));
}

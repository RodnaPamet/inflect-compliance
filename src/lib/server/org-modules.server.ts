/**
 * Which granted modules an organization holds, and which of its workspaces a
 * person opens a module in (Inflect Business P01.4, P02.1).
 *
 * An organization holds a module when at least one of its live workspaces
 * holds it: the organization has a live grant for it (U26), the release flag
 * names the workspace (U19), and the workspace has not opted out. The answer
 * per workspace is `heldByWorkspace` in `module-grants.server.ts`, the one
 * reader of the grant tables, so the organization console and the workspace
 * gate can never disagree. An organization whose every workspace opted out
 * holds nothing: its module page would list no workspace to open.
 *
 * With no workspace named for any module (production today), nothing is read
 * from the database: every organization holds nothing.
 */
import prisma from '@/lib/prisma';
import { editionAdmitsOrgPath, type ProductEdition } from '@/lib/edition/edition';
import { isOrgAdminTier } from '@/lib/org-roles';
import { GRANTED_MODULES, heldModuleFlagsOf, type GrantedModuleId, type HeldModuleFlags } from '@/lib/modules/gate';
import { moduleNamesAnyWorkspace } from '@/lib/modules/tenant-modules';
import { heldByWorkspace } from './module-grants.server';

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

/** Each named module with the organization's live workspaces holding it. */
async function holdingWorkspaces(
    organizationId: string,
    modules: readonly GrantedModuleId[],
): Promise<Map<GrantedModuleId, OrgWorkspaceRow[]>> {
    const out = new Map<GrantedModuleId, OrgWorkspaceRow[]>(modules.map((m) => [m, []]));
    const named = modules.filter(moduleNamesAnyWorkspace);
    if (named.length === 0) return out;
    const workspaces = await liveWorkspaces(organizationId);
    const held = await heldByWorkspace(organizationId, workspaces, named);
    for (const m of named) out.set(m, workspaces.filter((w) => held.get(w.id)?.includes(m)));
    return out;
}

/** The granted modules the organization holds, in registry order. */
export async function orgGrantedModules(organizationId: string): Promise<GrantedModuleId[]> {
    const holding = await holdingWorkspaces(organizationId, GRANTED_MODULES);
    return GRANTED_MODULES.filter((m) => (holding.get(m)?.length ?? 0) > 0);
}

/** The same answer, in the shape the organization's context carries. */
export async function orgModuleFlags(organizationId: string): Promise<HeldModuleFlags> {
    const held = await orgGrantedModules(organizationId);
    return heldModuleFlagsOf(held);
}

/**
 * The held flags whose organization page the edition admits: what the
 * organization's module switcher lists. Every root of the registry, none named
 * here, so a module added there reaches the switcher.
 */
export function moduleFlagsAdmittedByEdition(held: HeldModuleFlags, edition: ProductEdition, orgSlug: string): HeldModuleFlags {
    return Object.fromEntries(
        Object.entries(held).map(([root, holds]) => [root, holds === true && editionAdmitsOrgPath(edition, `/org/${orgSlug}/${root}`)]),
    );
}

/** Whether the organization holds `module`. */
export async function orgHoldsModule(organizationId: string, module: GrantedModuleId): Promise<boolean> {
    return ((await holdingWorkspaces(organizationId, [module])).get(module)?.length ?? 0) > 0;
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
    const holding = (await holdingWorkspaces(viewer.organizationId, [module])).get(module) ?? [];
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

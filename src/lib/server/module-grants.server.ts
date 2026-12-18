/**
 * Whether a workspace holds CRM or ERP, on the server (Inflect Business P02.1,
 * decisions D2 and D14 of `docs/inflect-business/module-contracts.md`).
 *
 * ═══ THREE TERMS, ALL REQUIRED ═══
 *
 * A workspace holds a module only when:
 *
 *   1. the release flag names its slug (`moduleFlagAdmits`, U19: pre-release
 *      work runs behind flags in production, on internal workspaces only);
 *   2. its ORGANIZATION holds a live `OrganizationModuleGrant` for the module
 *      (U26: modules are granted to an organization and inherited by its
 *      workspaces); and
 *   3. the workspace has no `TenantModuleOptOut` for it (U26: an organization
 *      admin may switch a module off for one workspace).
 *
 * The flag is asked first and with no database, so a workspace the flag does
 * not name (every workspace in production today) costs no query. A workspace
 * with no organization holds nothing: grants are given only to an
 * organization, and no grant is given to a workspace directly.
 *
 * This file is the ONLY reader of the two grant tables
 * (`tests/guards/module-grant-single-seam.test.ts`); their only writer is
 * `src/app-layer/usecases/org-module-grants.ts`. The organization console's
 * questions (which workspaces of an organization hold a module) are
 * `org-modules.server.ts`, which reads through `heldByWorkspace` here.
 *
 * Every refusal is a 404 with `MODULE_NOT_GRANTED`, so a workspace without a
 * module learns nothing about the module's routes.
 *
 * ═══ THE ORGANIZATION'S MODULE POLICY (P02.1b) ═══
 *
 * An organization in EXPLICIT mode (`Organization.modulePolicy`, decision D2)
 * reaches the Platform surfaces `src/lib/modules/policy.ts` lists and the
 * modules it holds, and nothing of GRC or Audit. This file is the server's
 * reader of the mode (the sign-in claims are the edge's): the API gate below
 * asks it for a path outside the module roots, and the `(app)` layout asks
 * `explicitPolicyRefusesPage`. The mode is read only when the path is one
 * explicit mode would refuse, so a Platform path costs nothing, and a
 * workspace with no organization is LEGACY with no read.
 */
import type { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { notFound } from '@/lib/errors/types';
import {
    GRANTED_MODULES,
    MODULE_NOT_GRANTED,
    heldModuleFlagsOf,
    classifyModulePath,
    type GrantedModuleId,
    MODULE_POLICY_REVISION,
    type HeldModuleFlags,
    type ModuleJobRefusal,
} from '@/lib/modules/gate';
import { moduleFlagAdmits, moduleNamesAnyWorkspace } from '@/lib/modules/tenant-modules';
import {
    coerceModulePolicy,
    explicitPolicyAdmitsPath,
    explicitPolicyAdmitsTenantPath,
    type ModulePolicyMode,
} from '@/lib/modules/policy';

/** The workspace facts the three terms need. */
export interface ModuleGrantTenant {
    readonly id: string;
    readonly slug: string;
    readonly organizationId: string | null;
}

interface WorkspaceRow {
    readonly id: string;
    readonly slug: string;
}

/**
 * Which of `modules` each workspace holds, for workspaces of ONE organization.
 * Two bounded reads at most: the organization's live grants, then the opt-outs
 * of the workspaces the flag names. A workspace the flag names for nothing is
 * never asked about.
 */
export async function heldByWorkspace(
    organizationId: string,
    workspaces: readonly WorkspaceRow[],
    modules: readonly GrantedModuleId[] = GRANTED_MODULES,
): Promise<Map<string, GrantedModuleId[]>> {
    const held = new Map<string, GrantedModuleId[]>(workspaces.map((w) => [w.id, []]));
    const flagged = modules.filter((m) => workspaces.some((w) => moduleFlagAdmits(m, w.slug)));
    if (flagged.length === 0) return held;

    const grants = await prisma.organizationModuleGrant.findMany({
        where: { organizationId, revokedAt: null, module: { in: [...flagged] } },
        select: { module: true },
        take: GRANTED_MODULES.length,
    });
    const granted = flagged.filter((m) => grants.some((g) => g.module === m));
    if (granted.length === 0) return held;

    const asked = workspaces.filter((w) => granted.some((m) => moduleFlagAdmits(m, w.slug)));
    const optOuts = await prisma.tenantModuleOptOut.findMany({
        where: { tenantId: { in: asked.map((w) => w.id) }, module: { in: [...granted] } },
        select: { tenantId: true, module: true },
        take: asked.length * granted.length,
    });
    const optedOut = new Set(optOuts.map((o) => `${o.module}:${o.tenantId}`));
    for (const w of asked) {
        held.set(
            w.id,
            granted.filter((m) => moduleFlagAdmits(m, w.slug) && !optedOut.has(`${m}:${w.id}`)),
        );
    }
    return held;
}

/** The granted modules the workspace holds, in registry order. */
export async function readHeldModules(tenant: ModuleGrantTenant): Promise<GrantedModuleId[]> {
    if (!tenant.organizationId) return [];
    if (!GRANTED_MODULES.some((m) => moduleFlagAdmits(m, tenant.slug))) return [];
    const held = await heldByWorkspace(tenant.organizationId, [{ id: tenant.id, slug: tenant.slug }]);
    return held.get(tenant.id) ?? [];
}

/**
 * The granted modules a workspace known only by its id holds: the question a
 * background job asks, which has a tenant id and nothing else (P02.3). No read
 * at all while the release flag names no workspace for any module. A
 * soft-deleted or unknown workspace holds nothing.
 */
export async function readHeldModulesById(tenantId: string): Promise<GrantedModuleId[]> {
    if (!GRANTED_MODULES.some((m) => moduleNamesAnyWorkspace(m))) return [];
    const row = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt) return [];
    return readHeldModules(row);
}

export type ModuleJobAdmission =
    | { readonly admitted: true; readonly heldModules: GrantedModuleId[] }
    | { readonly admitted: false; readonly reason: ModuleJobRefusal };

/**
 * The held modules of many workspaces at once, for a job that reads across
 * workspaces (P02.3): one read of the workspaces, then `heldByWorkspace` per
 * organization. No read at all while the release flag names no workspace. A
 * soft-deleted or unknown workspace holds nothing.
 */
export async function readHeldModulesByTenantIds(
    tenantIds: readonly string[],
): Promise<Map<string, GrantedModuleId[]>> {
    const ids = [...new Set(tenantIds)];
    const held = new Map<string, GrantedModuleId[]>(ids.map((id) => [id, []]));
    if (ids.length === 0 || !GRANTED_MODULES.some((m) => moduleNamesAnyWorkspace(m))) return held;
    const rows = await prisma.tenant.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, slug: true, organizationId: true },
        take: ids.length,
    });
    const byOrganization = new Map<string, WorkspaceRow[]>();
    for (const row of rows) {
        if (!row.organizationId) continue;
        byOrganization.set(row.organizationId, [...(byOrganization.get(row.organizationId) ?? []), row]);
    }
    for (const [organizationId, workspaces] of byOrganization) {
        for (const [id, modules] of await heldByWorkspace(organizationId, workspaces)) held.set(id, modules);
    }
    return held;
}

/**
 * Keep the rows a cross-workspace job may act on: every legacy row (no
 * module), and a module's row only where its workspace holds that module now
 * (P02.3). For a job that reads the task engine through the owning client,
 * which the row policy does not bind (the deadline monitor). A row that names
 * a module the registry does not know is dropped.
 */
export async function keepRowsOfHeldModules<T extends { readonly tenantId: string; readonly sourceModule: string | null }>(
    rows: readonly T[],
): Promise<T[]> {
    const tenantsWithModuleRows = rows.filter((r) => r.sourceModule !== null).map((r) => r.tenantId);
    if (tenantsWithModuleRows.length === 0) return [...rows];
    const held = await readHeldModulesByTenantIds(tenantsWithModuleRows);
    return rows.filter(
        (r) => r.sourceModule === null || (held.get(r.tenantId) ?? []).some((m) => m === r.sourceModule),
    );
}

/**
 * Whether a job of `owner` may run for the workspace its payload names,
 * decided when the job RUNS, not when it was queued (P02.3): a grant
 * withdrawn, or a workspace opted out, while the job waited in the queue
 * stops it. The payload's `tenantId` names the workspace; anything that is
 * not a non-empty string is no workspace, and a module job with no workspace
 * is refused rather than run for every workspace. A payload's
 * `policyRevision` (the module outbox writes one, P02.3b) above this build's
 * `MODULE_POLICY_REVISION` is refused first, as `NEWER_POLICY`: the work was
 * written under rules this worker does not know, so a newer worker runs it.
 */
export async function readModuleJobAdmission(owner: GrantedModuleId, payload: unknown): Promise<ModuleJobAdmission> {
    const fields = payload && typeof payload === 'object' ? (payload as Readonly<Record<string, unknown>>) : {};
    // Work written under newer module rules than this build enforces (a module
    // event names the writer's revision) waits for a worker that knows them
    // (P02.3b). Asked first: an older build must not decide it at all.
    const revision = fields.policyRevision;
    if (typeof revision === 'number' && revision > MODULE_POLICY_REVISION) {
        return { admitted: false, reason: 'NEWER_POLICY' };
    }
    const tenantId = fields.tenantId;
    if (typeof tenantId !== 'string' || tenantId.trim() === '') return { admitted: false, reason: 'NO_TENANT' };
    const heldModules = await readHeldModulesById(tenantId);
    return heldModules.includes(owner)
        ? { admitted: true, heldModules }
        : { admitted: false, reason: 'MODULE_NOT_HELD' };
}

/** The same answer, in the shape the tenant context carries. */
export async function readHeldModuleFlags(tenant: ModuleGrantTenant): Promise<HeldModuleFlags> {
    const held = await readHeldModules(tenant);
    return heldModuleFlagsOf(held);
}

/** Whether the workspace holds `module`. The flag is asked before any read. */
export async function tenantHoldsModule(tenant: ModuleGrantTenant, module: GrantedModuleId): Promise<boolean> {
    if (!moduleFlagAdmits(module, tenant.slug)) return false;
    return (await readHeldModules(tenant)).includes(module);
}

/**
 * Whether the live workspace whose URL slug is `tenantSlug` holds `module`:
 * the question a module's own layout asks, which knows only the slug. A
 * soft-deleted or unknown workspace holds nothing.
 */
export async function tenantSlugHoldsModule(tenantSlug: string, module: GrantedModuleId): Promise<boolean> {
    if (!moduleFlagAdmits(module, tenantSlug)) return false;
    const row = await prisma.tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt) return false;
    return tenantHoldsModule(row, module);
}

/**
 * The module policy of the organization a workspace belongs to. No
 * organization is LEGACY, with no read. An organization named but not read
 * (deleted under the request) is EXPLICIT: the narrower mode, so a read that
 * fails to find the row never widens what is reachable.
 */
export async function readTenantModulePolicy(
    tenant: { readonly organizationId: string | null | undefined } | { readonly tenantSlug: string },
): Promise<ModulePolicyMode> {
    if ('organizationId' in tenant) {
        if (!tenant.organizationId) return 'LEGACY';
        const org = await prisma.organization.findUnique({
            where: { id: tenant.organizationId },
            select: { modulePolicy: true },
        });
        return org ? coerceModulePolicy(org.modulePolicy) : 'EXPLICIT';
    }
    const row = await prisma.tenant.findUnique({
        where: { slug: tenant.tenantSlug },
        select: { organizationId: true, organization: { select: { modulePolicy: true } } },
    });
    if (!row?.organizationId) return 'LEGACY';
    return row.organization ? coerceModulePolicy(row.organization.modulePolicy) : 'EXPLICIT';
}

/**
 * The page gate for the `(app)` layout: whether the workspace's organization
 * is in EXPLICIT mode and the page is one that mode does not reach. A page
 * explicit mode admits (and a module page, which the module gate decides) is
 * never read about. A missing path is judged as the edition judges it: it
 * cannot be shown to be a Platform page, so an explicit workspace is refused.
 */
export async function explicitPolicyRefusesPage(
    tenantSlug: string,
    pathname: string | null | undefined,
): Promise<boolean> {
    if (pathname && explicitPolicyAdmitsTenantPath(pathname)) return false;
    return (await readTenantModulePolicy({ tenantSlug })) === 'EXPLICIT';
}

/**
 * The API gate: refuse a request under a module root the workspace does not
 * hold, as a 404 (`MODULE_NOT_GRANTED`). Called by the context builders for a
 * session and for an API key alike, BEFORE the edition gate. `tenant` is the
 * workspace the context resolved, which must also be the one the path names:
 * a key or a session for one workspace never reaches another's module. A
 * module root outside the workspace tree, or a path that cannot be read, is
 * refused whatever the grants say. A call with no request is a server
 * component's, whose page the layouts have already judged.
 *
 * A path outside the module roots is refused the same way when the
 * workspace's organization is in EXPLICIT mode and the path is not a Platform
 * surface (P02.1b): a CRM-only workspace inherits nothing of GRC, whatever
 * its edition admits. The mode is read only for a path explicit mode would
 * refuse.
 */
export async function assertModuleAdmitsRequest(
    tenant: ModuleGrantTenant,
    req: NextRequest | undefined,
): Promise<void> {
    if (!req) return;
    const pathname = new URL(req.url).pathname;
    const path = classifyModulePath(pathname);
    if (path.kind === 'outside') {
        if (
            tenant.organizationId &&
            !explicitPolicyAdmitsPath(pathname) &&
            (await readTenantModulePolicy({ organizationId: tenant.organizationId })) === 'EXPLICIT'
        ) {
            throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
        }
        return;
    }
    const admitted =
        path.kind === 'module' &&
        path.tenantSlug.toLowerCase() === tenant.slug.toLowerCase() &&
        (await tenantHoldsModule(tenant, path.module));
    if (!admitted) throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
}

/**
 * The data gate: every read or write of a module's data asks this first, so a
 * module's data is never loaded for a workspace that does not hold it,
 * whatever path, page or job reached the usecase. The context's slug is asked
 * of the flag first, with no read; the workspace row is then read by the
 * context's id, and its own slug and organization decide. A context with no
 * workspace holds nothing. Refuses as the API gate does: a 404,
 * `MODULE_NOT_GRANTED`.
 */
export async function assertTenantHoldsModule(
    ctx: { readonly tenantId?: string | null; readonly tenantSlug?: string | null },
    module: GrantedModuleId,
): Promise<void> {
    const refuse = () => notFound('Not Found', { reason: MODULE_NOT_GRANTED });
    if (!ctx.tenantId || !moduleFlagAdmits(module, ctx.tenantSlug)) throw refuse();
    const row = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { id: true, slug: true, organizationId: true, deletedAt: true },
    });
    if (!row || row.deletedAt || !(await tenantHoldsModule(row, module))) throw refuse();
}

/** At most this many workspaces a module's nightly jobs are enqueued for in one pass. */
export const MODULE_WORKSPACES_TAKE = 5000;

/**
 * The live workspaces that hold `module` now, ids in order (Islestone module
 * A2d): the organizations with a live grant, their live workspaces, then each
 * workspace's own answer (the release flag and its opt-out). No read at all
 * while the release flag names no workspace. Bounded; a pass past the bound
 * reports `truncated`, never a silent cut.
 */
export async function listWorkspacesHoldingModule(module: GrantedModuleId): Promise<{ tenantIds: string[]; truncated: boolean }> {
    if (!moduleNamesAnyWorkspace(module)) return { tenantIds: [], truncated: false };
    const grants = await prisma.organizationModuleGrant.findMany({
        where: { module, revokedAt: null },
        select: { organizationId: true },
        take: MODULE_WORKSPACES_TAKE,
    });
    if (grants.length === 0) return { tenantIds: [], truncated: false };
    const rows = await prisma.tenant.findMany({
        where: { organizationId: { in: grants.map((g) => g.organizationId) }, deletedAt: null },
        orderBy: { id: 'asc' },
        take: MODULE_WORKSPACES_TAKE + 1,
        select: { id: true },
    });
    const truncated = rows.length > MODULE_WORKSPACES_TAKE;
    const held = await readHeldModulesByTenantIds(rows.slice(0, MODULE_WORKSPACES_TAKE).map((r) => r.id));
    return { tenantIds: [...held].filter(([, modules]) => modules.includes(module)).map(([id]) => id).sort(), truncated };
}

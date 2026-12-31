/**
 * Tenant context resolvers.
 *
 * These functions resolve the current tenant context for a request,
 * using TenantMembership as the authoritative source of truth.
 *
 * Design decisions:
 *   - Permissions are computed from the tenant membership role
 */
import { oncePerRequest } from '@/lib/server/request-once';
import prisma from './prisma';
import { notFound, forbidden } from '@/lib/errors/types';
import type { Role, Tenant, TenantMembership, TenantCustomRole } from '@prisma/client';
import {
    membershipInflectRole,
    permissionsForMembership,
    resolveModuleRoles,
    withHeldModules,
    type PermissionSet,
} from '@/lib/permissions';
import type { ModuleRoleRow, ModuleRoles } from '@/lib/modules/role-layers';
import { gateFactsOnce, type GateFacts } from '@/lib/server/gate-facts.server';
import { readModuleAccess, readableModulesOf, type WorkspaceModuleAccess } from '@/lib/server/module-grants.server';
import type { GrantedModuleId } from '@/lib/modules/gate';

// ─── Permission shape ───

export interface Permissions {
    canRead: boolean;
    canWrite: boolean;
    canAdmin: boolean;
    canAudit: boolean;
    canExport: boolean;
}

export interface TenantContext {
    tenant: Tenant;
    /** With its module role rows: all that `permissionsForMembership` asks. */
    membership: TenantMembership & { customRole: TenantCustomRole | null; moduleRoles: ModuleRoleRow[] };
    role: Role;
    customRole: TenantCustomRole | null;
    permissions: Permissions;
    appPermissions: PermissionSet;
    /**
     * The CRM and ERP modules the workspace holds (Inflect Business P02.2):
     * flag, organization grant, no opt-out, and a commercial term (P12.1b),
     * read-only ones included. `appPermissions` already has every key of a
     * module it does not hold switched off, and every key but the read keys
     * of a read-only one.
     */
    heldModules: GrantedModuleId[];
    /**
     * The held modules the workspace may only read (P12.1b): a subset of
     * `heldModules`. `resolveTenantContext` always sets it; absent reads as none.
     */
    readOnlyModules?: GrantedModuleId[];
    /**
     * The answer `heldModules` was made from, for this person. A context builder hands
     * it to the API gate and keeps it for the data gates, so one request asks once.
     * `resolveTenantContext` always sets it; absent is read.
     */
    moduleAccess?: WorkspaceModuleAccess;
    /**
     * The person's role in each held, role-layered module (owner decision
     * 802), read with the membership; `appPermissions` holds what it gives.
     */
    moduleRoles: ModuleRoles;
    /**
     * What the request's other gates ask (single sign-on, edition), read with the
     * rest. `resolveTenantContext` always sets it; a gate without it reads for itself.
     */
    gate?: GateFacts;
}

// ─── Permission calculator ───

const ROLE_ORDER: Record<Role, number> = {
    OWNER: 5,
    ADMIN: 4,
    EDITOR: 3,
    AUDITOR: 2,
    READER: 1,
    // #3699 — READER's coarse tier, so `canWrite`, `canAdmin`, `canAudit` and
    // `canExport` are all false. AI_ADMIN's authority is the agent keys in its
    // `PermissionSet`, never this ladder: a level above 1 would admit it to
    // every usecase that gates on the coarse tier alone, which is most of the
    // product's writes.
    AI_ADMIN: 1,
    // #6041 — rung 0: no coarse flag at all, `canRead` included. An External
    // auditor's reach is its own grant on the request context
    // (`ctx.externalAudit`), never this ladder or a permission key.
    EXTERNAL_AUDITOR: 0,
    // Infleqt Audit 2a — rung 0, as the External auditor: a Client's reach is
    // its own scope, never this ladder or a permission key.
    CLIENT: 0,
    // Module map, 8.4f — rung 0, as the two above: a guest's reach is a list of
    // the Islestone module's requests, never this ladder.
    PROJECT_GUEST: 0,
};

/**
 * A role's rung on the coarse ladder (`ROLE_ORDER`), 0 for a value the ladder
 * does not know. Exported so a caller comparing two coarse tiers reads THIS
 * ladder rather than a copy of it (#5306: the per-request API-key raise).
 */
export function coarseRoleLevel(role: Role): number {
    return ROLE_ORDER[role] ?? 0;
}

export function computePermissions(role: Role): Permissions {
    const level = ROLE_ORDER[role] ?? 0;
    return {
        canRead: level >= 1,
        canWrite: level >= 3,
        canAdmin: level >= 4,
        canAudit: role === 'AUDITOR' || level >= 4,
        canExport: level >= 2,
    };
}

// ─── Tenant context resolver ───

export async function resolveTenantContext(
    params: { tenantSlug?: string; tenantId?: string },
    userId: string
): Promise<TenantContext> {
    return tenantContextOnce(params.tenantSlug, params.tenantId, userId);
}

/**
 * The resolver by plain values, so that a page and the layouts around it, which each ask
 * for the same person in the same workspace, read it once. So do the reads that travel in
 * one request; in any other API route, and in a job, every call reads.
 */
const tenantContextOnce = oncePerRequest(readTenantContext);

async function readTenantContext(
    tenantSlug: string | undefined,
    tenantId: string | undefined,
    userId: string
): Promise<TenantContext> {
    let tenant: Tenant | null = null;

    if (tenantSlug) {
        tenant = await prisma.tenant.findUnique({
            where: { slug: tenantSlug },
        });
    } else if (tenantId) {
        tenant = await prisma.tenant.findUnique({
            where: { id: tenantId },
        });
    } else {
        throw notFound('Tenant identifier required');
    }

    if (!tenant) {
        throw notFound('Tenant not found');
    }

    // Soft-deleted (removed from the org admin panel) tenants are
    // inaccessible. This is the single authoritative gate — every /t and
    // /api/t request resolves through here — so denying it once makes a
    // removed tenant unreachable everywhere, regardless of stale JWT
    // claims or cached listings. Same anti-enumeration shape as
    // "not found".
    if (tenant.deletedAt) {
        throw notFound('Tenant not found');
    }

    const member = await prisma.tenantMembership.findUnique({
        where: {
            tenantId_userId: {
                tenantId: tenant.id,
                userId,
            },
        },
    });

    if (!member) {
        throw forbidden('Not a member of this tenant');
    }

    // Block deactivated or removed members from accessing tenant resources
    const memberStatus = member.status;
    if (memberStatus === 'DEACTIVATED') {
        throw forbidden('Your account has been deactivated by a tenant administrator. Contact your admin for access.');
    }
    if (memberStatus === 'REMOVED') {
        throw forbidden('You are no longer a member of this tenant.');
    }
    // Only an ACTIVE membership opens the workspace. The two above are named
    // for their wording; INVITED, or a status added later, is refused here.
    if (memberStatus !== 'ACTIVE') {
        throw forbidden('Not a member of this tenant');
    }

    // Resolve permissions through the one path (`permissionsForMembership`):
    // the custom role over its base when it has one, else the built-in role;
    // each role-layered module's keys from the member's role in it (owner
    // decision 802); the restricted keys an OWNER granted (U20). Then every key
    // of a module the workspace does not hold is switched off (P02.2b), and
    // every key but the read keys of a module it holds read-only (P12.1b),
    // and every key of a module bought by the seat this person holds no seat
    // for (P12.1c).
    const customRole = member.customRoleId
        ? await prisma.tenantCustomRole.findFirst({ where: { id: member.customRoleId, tenantId: tenant.id } })
        : null;
    // The member's role in each role-layered module (owner decision 802), and
    // what the gates of the request ask after this, in one statement.
    const gate = await gateFactsOnce(tenant.id, tenant.organizationId, userId);
    const membership = { ...member, customRole, moduleRoles: gate.moduleRoles };
    const effectiveRole = membershipInflectRole(membership);
    const moduleAccess = await readModuleAccess(tenant, { userId }, gate);
    const heldModules = readableModulesOf(moduleAccess);
    const appPermissions = withHeldModules(permissionsForMembership(membership), heldModules, moduleAccess.readOnly);
    const moduleRoles = resolveModuleRoles(membership.moduleRoles, effectiveRole, heldModules);

    return {
        tenant,
        membership,
        role: effectiveRole,
        customRole: membership.customRole,
        permissions: computePermissions(effectiveRole),
        appPermissions,
        heldModules,
        readOnlyModules: moduleAccess.readOnly,
        moduleAccess,
        moduleRoles,
        gate,
    };
}

// ─── Default tenant helper ───

/**
 * Get the default tenant for a user (first membership by creation date).
 *
 * @param userId - The user's ID
 * @returns TenantMembership with tenant, or null if user has no memberships
 */
export async function getDefaultTenantForUser(
    userId: string
): Promise<(TenantMembership & { tenant: Tenant }) | null> {
    return prisma.tenantMembership.findFirst({
        // Skip memberships whose tenant was soft-deleted — never default
        // a user into a removed tenant.
        where: { userId, tenant: { deletedAt: null } },
        orderBy: { createdAt: 'asc' },
        include: { tenant: true },
    });
}

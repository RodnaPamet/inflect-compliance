/**
 * The one writer of the module grant tables (Inflect Business P02.1, owner
 * decision U26: module → organization → workspace).
 *
 * ═══ TWO ACTS, TWO AUTHORITIES ═══
 *
 *   1. GRANTING a module to an organization, or withdrawing it, is the
 *      PLATFORM OPERATOR's, on the platform key, as the product edition is
 *      (`org-product-edition.ts`). An organization that could grant itself a
 *      module could give itself a product it has not bought. There is no
 *      organization-admin path to it.
 *   2. SWITCHING a granted module off for one workspace, or back on, is the
 *      organization's own, by an organization owner or admin
 *      (`canManageModules`). It only narrows: a workspace can never hold a
 *      module its organization was not granted.
 *
 * Neither act touches `Organization.productEdition`: the edition writer stays
 * the only edition writer (D2).
 *
 * ═══ AN AUDIT FIRM IS NOT OFFERED CRM OR ERP ═══
 *
 * An audit-edition organization is refused a grant (409,
 * `MODULE_NOT_OFFERED_TO_EDITION`). This follows the proposed answer to U16
 * (modules mix freely, audit firms apart), which is still open; the edition
 * gate refuses a module path in the audit edition anyway, so a grant there
 * would be dead weight the operator could mistake for access.
 *
 * ═══ AUDITED, IDEMPOTENT ═══
 *
 * Every change is one row on the organization's own hash-chained trail:
 * `ORG_MODULE_GRANTED` / `ORG_MODULE_REVOKED` (actor SYSTEM, by the platform
 * operator) and `ORG_MODULE_WORKSPACE_OPTED_OUT` / `_OPTED_IN` (actor the org
 * admin, naming the workspace by id). A call that changes nothing writes
 * nothing. The audit append runs after the write commits, in its own
 * transaction (`appendOrgAuditEntry` takes the organization's advisory lock);
 * a failure there is logged at ERROR and does not undo the change, as the
 * other organization settings writers behave.
 *
 * `tests/guards/module-grant-single-seam.test.ts` holds this file as the only
 * writer of both tables, and `src/lib/server/module-grants.server.ts` as their
 * only reader for access.
 */
import { Prisma, type GrantedModule, type OrgAuditAction } from '@prisma/client';
import prisma from '@/lib/prisma';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { coerceEdition } from '@/lib/edition/edition';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import type { OrgContext } from '../types';

/** The refusal code for a grant to an audit-edition organization. */
export const MODULE_NOT_OFFERED_TO_EDITION = 'MODULE_NOT_OFFERED_TO_EDITION' as const;

/** More live workspaces than any organization runs, as the organization console reads them. */
const ORG_WORKSPACE_READ_CAP = 500;

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

async function audit(entry: {
    organizationId: string;
    actorUserId: string | null;
    actorType: 'USER' | 'SYSTEM';
    action: OrgAuditAction;
    detailsJson: Record<string, unknown>;
    requestId: string | null;
}): Promise<void> {
    try {
        await appendOrgAuditEntry({ ...entry, targetUserId: null });
    } catch (err) {
        logger.error('org-module-grants.audit_emit_failed', {
            component: 'org-module-grants',
            organizationId: entry.organizationId,
            action: entry.action,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

// ─── 1. The platform operator's grant ───

export interface OrgModuleGrantResult {
    readonly organizationSlug: string;
    readonly module: GrantedModuleId;
    readonly granted: boolean;
    readonly changed: boolean;
    /** Live workspaces the change reaches (before any workspace's own opt-out). */
    readonly workspaceCount: number;
}

/**
 * Grant `module` to the organization, or withdraw it. Platform key only: the
 * route verifies the key before it calls this, and no other caller exists.
 */
export async function setOrganizationModuleGrantAsPlatform(input: {
    organizationSlug: string;
    module: GrantedModuleId;
    granted: boolean;
    requestId?: string | null;
}): Promise<OrgModuleGrantResult> {
    const org = await prisma.organization.findUnique({
        where: { slug: input.organizationSlug },
        select: { id: true, slug: true, productEdition: true },
    });
    if (!org) throw notFound(`Organization not found: ${input.organizationSlug}`);
    if (input.granted && coerceEdition(org.productEdition) === 'AUDIT') {
        throw new ConflictError('An audit-edition organization is not offered CRM or ERP.', {
            reason: MODULE_NOT_OFFERED_TO_EDITION,
        });
    }

    const grantedModule: GrantedModule = input.module;
    const now = new Date();
    let changed: boolean;
    if (input.granted) {
        // A revoked row is granted again in place: the unique key holds one row
        // per (organization, module), and its grantedAt restarts.
        const regranted = await prisma.organizationModuleGrant.updateMany({
            where: { organizationId: org.id, module: grantedModule, revokedAt: { not: null } },
            data: { grantedAt: now, revokedAt: null },
        });
        changed = regranted.count > 0;
        if (!changed) {
            try {
                await prisma.organizationModuleGrant.create({
                    data: { organizationId: org.id, module: grantedModule, grantedAt: now },
                });
                changed = true;
            } catch (err) {
                if (!isUniqueViolation(err)) throw err;
                changed = false; // already granted
            }
        }
    } else {
        const revoked = await prisma.organizationModuleGrant.updateMany({
            where: { organizationId: org.id, module: grantedModule, revokedAt: null },
            data: { revokedAt: now },
        });
        changed = revoked.count > 0;
    }

    const workspaceCount = await prisma.tenant.count({ where: { organizationId: org.id, deletedAt: null } });
    if (changed) {
        await audit({
            organizationId: org.id,
            actorUserId: null,
            actorType: 'SYSTEM',
            action: input.granted ? 'ORG_MODULE_GRANTED' : 'ORG_MODULE_REVOKED',
            detailsJson: { module: input.module, by: 'platform-operator', workspaceCount },
            requestId: input.requestId ?? null,
        });
        logger.info('organization module grant changed', {
            component: 'org-module-grants',
            organizationId: org.id,
            module: input.module,
            granted: input.granted,
        });
    }
    return { organizationSlug: org.slug, module: input.module, granted: input.granted, changed, workspaceCount };
}

// ─── 2. The organization's per-workspace switch ───

export interface OrgModuleWorkspaceState {
    readonly tenantSlug: string;
    readonly name: string;
    /** The modules switched off for this workspace, in registry order. */
    readonly optedOut: GrantedModuleId[];
}

export interface OrgModuleSettings {
    /** The modules the organization holds a live grant for, in registry order. */
    readonly granted: GrantedModuleId[];
    readonly workspaces: OrgModuleWorkspaceState[];
    /** Whether the caller may switch a module off or on for a workspace. */
    readonly canManage: boolean;
}

/**
 * The organization's grants and each live workspace's switches. Any member who
 * sees the portfolio may read them; the release flag is not consulted, so the
 * page shows what the organization was granted, not what is released yet.
 */
export async function getOrgModuleSettings(ctx: OrgContext): Promise<OrgModuleSettings> {
    if (!ctx.permissions.canViewPortfolio) {
        throw forbidden('You do not have access to this organization.');
    }
    const [grants, workspaces] = await Promise.all([
        prisma.organizationModuleGrant.findMany({
            where: { organizationId: ctx.organizationId, revokedAt: null },
            select: { module: true },
            take: GRANTED_MODULES.length,
        }),
        prisma.tenant.findMany({
            where: { organizationId: ctx.organizationId, deletedAt: null },
            select: { id: true, slug: true, name: true },
            orderBy: { createdAt: 'asc' },
            take: ORG_WORKSPACE_READ_CAP,
        }),
    ]);
    const optOuts =
        workspaces.length === 0
            ? []
            : await prisma.tenantModuleOptOut.findMany({
                  where: { tenantId: { in: workspaces.map((w) => w.id) } },
                  select: { tenantId: true, module: true },
                  take: workspaces.length * GRANTED_MODULES.length,
              });
    return {
        granted: GRANTED_MODULES.filter((m) => grants.some((g) => g.module === m)),
        workspaces: workspaces.map((w) => ({
            tenantSlug: w.slug,
            name: w.name,
            optedOut: GRANTED_MODULES.filter((m) => optOuts.some((o) => o.tenantId === w.id && o.module === m)),
        })),
        canManage: ctx.permissions.canManageModules,
    };
}

export interface WorkspaceModuleSwitchResult {
    readonly tenantSlug: string;
    readonly module: GrantedModuleId;
    readonly optedOut: boolean;
    readonly changed: boolean;
}

/**
 * Switch `module` off (`optedOut: true`) or back on for one workspace of the
 * organization. `canManageModules` is checked by the route's
 * `requireOrgPermission`, which audits a refusal, and again here. The
 * workspace must be a live workspace of THIS organization: a slug of another
 * organization's workspace is a 404, as an unknown one is. Switching a module
 * on gives the workspace nothing its organization was not granted.
 */
export async function setWorkspaceModuleOptOut(
    ctx: OrgContext,
    input: { tenantSlug: string; module: GrantedModuleId; optedOut: boolean },
): Promise<WorkspaceModuleSwitchResult> {
    if (!ctx.permissions.canManageModules) {
        throw forbidden('Only an organization owner or admin can switch a module for a workspace.');
    }
    const tenant = await prisma.tenant.findFirst({
        where: { slug: input.tenantSlug, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true, slug: true },
    });
    if (!tenant) throw notFound('Workspace not found in this organization.');

    const grantedModule: GrantedModule = input.module;
    let changed: boolean;
    if (input.optedOut) {
        try {
            await prisma.tenantModuleOptOut.create({ data: { tenantId: tenant.id, module: grantedModule } });
            changed = true;
        } catch (err) {
            if (!isUniqueViolation(err)) throw err;
            changed = false; // already switched off
        }
    } else {
        const removed = await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: tenant.id, module: grantedModule } });
        changed = removed.count > 0;
    }

    if (changed) {
        await audit({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: input.optedOut ? 'ORG_MODULE_WORKSPACE_OPTED_OUT' : 'ORG_MODULE_WORKSPACE_OPTED_IN',
            detailsJson: { module: input.module, tenantId: tenant.id, tenantSlug: tenant.slug },
            requestId: ctx.requestId,
        });
    }
    return { tenantSlug: tenant.slug, module: input.module, optedOut: input.optedOut, changed };
}

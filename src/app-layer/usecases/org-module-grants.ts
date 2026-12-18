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
 * ═══ AN AUDIT FIRM IS NOT OFFERED A MODULE ═══
 *
 * An audit-edition organization is refused a grant (409,
 * `MODULE_NOT_OFFERED_TO_EDITION`). This follows the proposed answer to U16
 * (modules mix freely, audit firms apart), which is still open; the edition
 * gate refuses a module path in the audit edition anyway, so a grant there
 * would be dead weight the operator could mistake for access.
 *
 * ═══ PM IS NOT COMBINED WITH CRM OR ERP YET ═══
 *
 * Owner decision 836 (U16's rows for Islestone's module): PM alone in an
 * EXPLICIT organization, PM with GRC in a legacy Compliance organization, and
 * PM with CRM or ERP only after U16 is decided for them. So a grant of PM to
 * an organization holding CRM or ERP is refused, and so is a grant of CRM or
 * ERP to one holding PM (409 `MODULE_COMBINATION_NOT_OFFERED`). The check and
 * the write share one transaction under the organization's grant lock, so two
 * grants at once cannot both pass it. A withdrawal is never refused.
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
 * ═══ THE MODULE POLICY (P02.1b) ═══
 *
 * `Organization.modulePolicy` is the third thing this file writes, and the
 * only place it is written. EXPLICIT holds every workspace of the organization
 * to the Platform surfaces and the modules it holds (decision D2). The
 * platform operator sets it, on the platform key, and only for an
 * organization with no workspace at all, so no workspace that already uses
 * GRC ever loses it. It is one-way: nothing moves an organization back to
 * LEGACY (409 `MODULE_POLICY_ONE_WAY`, and a trigger refuses it for every
 * writer). The mode is stored apart from the grants, so revoking an explicit
 * organization's last grant leaves it explicit, reaching the Platform alone,
 * never the whole Compliance product.
 *
 * `tests/guards/module-grant-single-seam.test.ts` holds this file as the only
 * writer of both tables and of the mode, and
 * `src/lib/server/module-grants.server.ts` as their only reader for access.
 */
import { Prisma, type GrantedModule, type OrgAuditAction } from '@prisma/client';
import prisma from '@/lib/prisma';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { logger } from '@/lib/observability/logger';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { coerceModulePolicy, type ModulePolicyMode } from '@/lib/modules/policy';
import type { OrgContext } from '../types';

/** The refusal code for a grant to an audit-edition organization. */
export const MODULE_NOT_OFFERED_TO_EDITION = 'MODULE_NOT_OFFERED_TO_EDITION' as const;

/** The refusal code for setting EXPLICIT on an organization that has a workspace. */
export const MODULE_POLICY_ORG_HAS_WORKSPACES = 'MODULE_POLICY_ORG_HAS_WORKSPACES' as const;

/** The refusal code for moving an organization out of EXPLICIT. */
export const MODULE_POLICY_ONE_WAY = 'MODULE_POLICY_ONE_WAY' as const;

/** The refusal code for a grant that would combine modules not yet offered together (decision 836). */
export const MODULE_COMBINATION_NOT_OFFERED = 'MODULE_COMBINATION_NOT_OFFERED' as const;

/**
 * Modules not yet offered alongside each other (decision 836): each key is
 * refused while any module it names is granted. Symmetric by construction.
 */
export const MODULES_NOT_COMBINED: Readonly<Partial<Record<GrantedModuleId, readonly GrantedModuleId[]>>> = {
    PM: ['CRM', 'ERP'],
    CRM: ['PM'],
    ERP: ['PM'],
};

/** The refusal code for a module every reader knows and no writer takes yet. */
export const MODULE_NOT_OFFERED_YET = 'MODULE_NOT_OFFERED_YET' as const;

/**
 * Granted modules that ship readers first (the enum rule: a Prisma client
 * meeting a value it was not generated with fails the whole read). Deploy 1
 * teaches every reader the value; no grant or opt-out names it until deploy 2
 * removes it from this list. PM, Islestone's module (owner decisions 798 and
 * 807), was here from P2 until P3; the list is empty, and kept for the next
 * module that ships the same way.
 */
export const MODULES_NOT_OFFERED_YET: readonly GrantedModuleId[] = [];

function assertModuleOffered(module: GrantedModuleId): void {
    if (MODULES_NOT_OFFERED_YET.includes(module)) {
        throw new ConflictError(`The ${module} module is not offered yet.`, { reason: MODULE_NOT_OFFERED_YET });
    }
}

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
        select: { id: true, slug: true },
    });
    if (!org) throw notFound(`Organization not found: ${input.organizationSlug}`);
    assertModuleOffered(input.module);
    if (input.granted && (await readTenantEdition({ organizationId: org.id })) === 'AUDIT') {
        throw new ConflictError(`An audit-edition organization is not offered the ${input.module} module.`, {
            reason: MODULE_NOT_OFFERED_TO_EDITION,
        });
    }

    const grantedModule: GrantedModule = input.module;
    const now = new Date();
    let changed: boolean;
    if (input.granted) {
        changed = await prisma.$transaction(async (tx) => {
            // One grant at a time per organization, so the combination read
            // below and the write cannot interleave with another grant's.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`org-module-grant:${org.id}`}))`;
            const notWith = MODULES_NOT_COMBINED[input.module] ?? [];
            if (notWith.length > 0) {
                const held = await tx.organizationModuleGrant.findMany({
                    where: { organizationId: org.id, module: { in: [...notWith] }, revokedAt: null },
                    select: { module: true },
                    take: notWith.length,
                });
                if (held.length > 0) {
                    const names = held.map((h) => h.module).sort();
                    const list = names.join(', ');
                    throw new ConflictError(
                        `The ${input.module} module is not offered together with ${list} yet.`,
                        { reason: MODULE_COMBINATION_NOT_OFFERED, held: names },
                    );
                }
            }
            // A revoked row is granted again in place: the unique key holds one
            // row per (organization, module), and its grantedAt restarts.
            const regranted = await tx.organizationModuleGrant.updateMany({
                where: { organizationId: org.id, module: grantedModule, revokedAt: { not: null } },
                data: { grantedAt: now, revokedAt: null },
            });
            if (regranted.count > 0) return true;
            const live = await tx.organizationModuleGrant.count({
                where: { organizationId: org.id, module: grantedModule },
            });
            if (live > 0) return false; // already granted
            await tx.organizationModuleGrant.create({
                data: { organizationId: org.id, module: grantedModule, grantedAt: now },
            });
            return true;
        });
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

// ─── 1b. The platform operator's module policy ───

export interface OrgModulePolicyResult {
    readonly organizationSlug: string;
    readonly mode: ModulePolicyMode;
    readonly changed: boolean;
}

/**
 * Set the organization's module policy. Platform key only, as the grant is.
 *
 *   - EXPLICIT is set only while the organization has no workspace, live or
 *     awaiting purge (409 `MODULE_POLICY_ORG_HAS_WORKSPACES`): the workspaces
 *     it gains afterwards are made for its modules. The write is conditional
 *     on both facts, so a workspace that commits first refuses it.
 *   - An audit-edition organization is refused (409
 *     `MODULE_NOT_OFFERED_TO_EDITION`), as a grant is: explicit mode exists to
 *     run modules, which an audit firm is not offered (U16, proposed answer).
 *   - LEGACY is accepted only as a no-op on an organization already LEGACY;
 *     moving an EXPLICIT organization back is refused (409
 *     `MODULE_POLICY_ONE_WAY`), and the trigger
 *     `organization_module_policy_one_way` refuses it for any other writer.
 *
 * A call that changes nothing writes nothing. A change is one
 * `ORG_MODULE_POLICY_EXPLICIT` row on the organization's trail, actor SYSTEM.
 */
export async function setOrganizationModulePolicyAsPlatform(input: {
    organizationSlug: string;
    mode: ModulePolicyMode;
    requestId?: string | null;
}): Promise<OrgModulePolicyResult> {
    const org = await prisma.organization.findUnique({
        where: { slug: input.organizationSlug },
        select: { id: true, slug: true, modulePolicy: true },
    });
    if (!org) throw notFound(`Organization not found: ${input.organizationSlug}`);
    const current = coerceModulePolicy(org.modulePolicy);
    const unchanged: OrgModulePolicyResult = { organizationSlug: org.slug, mode: current, changed: false };

    if (input.mode === 'LEGACY') {
        if (current === 'EXPLICIT') {
            throw new ConflictError('An organization in explicit module mode stays in it.', {
                reason: MODULE_POLICY_ONE_WAY,
            });
        }
        return unchanged;
    }
    if (current === 'EXPLICIT') return unchanged;
    if ((await readTenantEdition({ organizationId: org.id })) === 'AUDIT') {
        throw new ConflictError('An audit-edition organization is not offered a module.', {
            reason: MODULE_NOT_OFFERED_TO_EDITION,
        });
    }

    const hasWorkspaces = () =>
        new ConflictError('Explicit module mode is set only on an organization with no workspace.', {
            reason: MODULE_POLICY_ORG_HAS_WORKSPACES,
        });
    if ((await prisma.tenant.count({ where: { organizationId: org.id } })) > 0) throw hasWorkspaces();

    const updated = await prisma.organization.updateMany({
        where: { id: org.id, modulePolicy: 'LEGACY', tenants: { none: {} } },
        data: { modulePolicy: 'EXPLICIT' },
    });
    if (updated.count === 0) {
        // Somebody else moved first: another explicit call (nothing to do), or
        // a workspace that committed between the count and the write.
        const now = await prisma.organization.findUnique({
            where: { id: org.id },
            select: { modulePolicy: true },
        });
        if (now && coerceModulePolicy(now.modulePolicy) === 'EXPLICIT') {
            return { organizationSlug: org.slug, mode: 'EXPLICIT', changed: false };
        }
        throw hasWorkspaces();
    }

    await audit({
        organizationId: org.id,
        actorUserId: null,
        actorType: 'SYSTEM',
        action: 'ORG_MODULE_POLICY_EXPLICIT',
        detailsJson: { from: 'LEGACY', to: 'EXPLICIT', by: 'platform-operator' },
        requestId: input.requestId ?? null,
    });
    logger.info('organization module policy set explicit', {
        component: 'org-module-grants',
        organizationId: org.id,
    });
    return { organizationSlug: org.slug, mode: 'EXPLICIT', changed: true };
}

// ─── 2. The organization's per-workspace switch ───

export interface OrgModuleWorkspaceState {
    readonly tenantSlug: string;
    readonly name: string;
    /** The modules switched off for this workspace, in registry order. */
    readonly optedOut: GrantedModuleId[];
}

export interface OrgModuleSettings {
    /** The organization's module policy (P02.1b). */
    readonly mode: ModulePolicyMode;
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
    const [org, grants, workspaces] = await Promise.all([
        prisma.organization.findUnique({
            where: { id: ctx.organizationId },
            select: { modulePolicy: true },
        }),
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
        // An organization that cannot be read is shown in the narrower mode.
        mode: org ? coerceModulePolicy(org.modulePolicy) : 'EXPLICIT',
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
    assertModuleOffered(input.module);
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

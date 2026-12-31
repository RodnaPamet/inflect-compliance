/**
 * Epic O-2 — tenant creation under an organization.
 *
 * Composes:
 *   1. `prisma.tenant.create` with `organizationId` set + a freshly-
 *      generated DEK (mirrors `createTenantWithDek`).
 *   2. OWNER `TenantMembership` for the creator (the user named on the
 *      OrgContext that authorised the request).
 *   3. `TenantOnboarding` row (matches the platform-admin
 *      `createTenantWithOwner` shape).
 *   4. After the transaction commits — `provisionAllOrgAdminsToTenant`
 *      so every existing ORG_ADMIN of the org gets an ADMIN
 *      membership in the new tenant.
 *   5. The workspace's modules (Inflect Business P12.3b): the organization
 *      admin's explicit choice among the organization's granted modules,
 *      written as per-workspace opt-outs in the same transaction by the
 *      module grant writer (`org-module-grants.ts`), and, after the commit,
 *      a review of the access that resulted: who holds the workspace and
 *      what the creator holds of each module (in full, to read, waiting for
 *      a seat, not yet, or switched off). The review is best-effort, like
 *      the provisioning: a failure to read it leaves `access` null and the
 *      workspace exactly as created.
 *
 * The creator's OWNER membership has `provisionedByOrgId = NULL` —
 * it's manually granted, not auto-provisioned. If the creator is later
 * removed as ORG_ADMIN, `deprovisionOrgAdmin` will NOT touch their
 * OWNER row (the predicate requires `provisionedByOrgId === orgId`).
 *
 * The provision call's skipDuplicates ignores the creator's pre-
 * existing OWNER row — it's a no-op for that user. Other ORG_ADMINs
 * get fresh ADMIN rows.
 */

import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { isOrgAdminTier } from '@/lib/org-roles';
import { financialYearEndOf } from '@/lib/financial-year-end';
import { financialYearEndColumnsForNewWorkspace } from './financial-year-end';
import type { UpdateFinancialYearEndInput } from '../schemas/financial-year-end.schemas';
import { Prisma } from '@prisma/client';

import prisma from '@/lib/prisma';
import { generateAndWrapDek } from '@/lib/security/tenant-keys';
import { provisionAllOrgAdminsToTenant } from './org-provisioning';
import { splitByReach } from '@/lib/auth/membership-agreement';
import { ConflictError, notFound } from '@/lib/errors/types';
import type { OrgContext } from '@/app-layer/types';
import { forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { getBillingMode, type Plan } from '@/lib/billing/entitlements';
import { recordTenantDeleted } from '@/lib/observability/business-metrics';
import { appendAuditEntryWithin } from '@/lib/audit/audit-writer';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import {
    applyNewWorkspaceModulesInTx,
    auditNewWorkspaceModuleChoice,
    planNewWorkspaceModulesInTx,
    type NewWorkspaceModulePlan,
} from './org-module-grants';
import { readModuleAccess } from '@/lib/server/module-grants.server';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModulePolicyMode } from '@/lib/modules/policy';
import { clearStandingInTx, clearedCodes } from './membership-standing';
import { stopLeaverAccessInTx } from './leaver-access';

export interface CreateTenantUnderOrgInput {
    name: string;
    slug: string;
    /** The client's financial year end, asked by an audit firm (1a). */
    financialYearEnd?: UpdateFinancialYearEndInput | null;
    /**
     * The organization's granted modules the workspace keeps (P12.3b). Absent
     * keeps every granted module, as before; an empty list keeps none.
     */
    modules?: readonly GrantedModuleId[] | null;
}

/** What the creator holds of one of the organization's modules in the new workspace. */
export type NewWorkspaceModuleAccess =
    /** Held in every key and every path. */
    | 'FULL'
    /** The organization's term for it lapsed or is suspended: read only. */
    | 'READ_ONLY'
    /** Bought by the seat, and the creator holds none yet. */
    | 'NEEDS_SEAT'
    /** Chosen, but not reachable yet: no plan covers it, or it is not released to the workspace. */
    | 'NOT_HELD'
    /** Not chosen: switched off for the workspace. */
    | 'SWITCHED_OFF';

/** The review of the access a new workspace was created with (P12.3b). */
export interface NewWorkspaceAccessReview {
    /** The organization's module policy: EXPLICIT reaches the modules and the platform alone, no GRC or Audit. */
    readonly mode: ModulePolicyMode;
    /** The creator's role in the new workspace. */
    readonly creatorRole: 'OWNER';
    /** The organization admins given the workspace as ADMIN, besides the creator. */
    readonly provisionedAdmins: number;
    /** Each of the organization's granted modules, in registry order. */
    readonly modules: ReadonlyArray<{ readonly module: GrantedModuleId; readonly access: NewWorkspaceModuleAccess }>;
}

export interface CreateTenantUnderOrgResult {
    tenant: { id: string; slug: string; name: string };
    /** Number of ORG_ADMINs auto-provisioned into the new tenant. The
     *  creator's OWNER row is excluded (skipped on the unique
     *  constraint), so this count covers the OTHER admins. */
    provisionedAdmins: number;
    /** The review of the resulting access; null when it could not be read. */
    access: NewWorkspaceAccessReview | null;
}

function moduleAccessOf(
    m: GrantedModuleId,
    plan: NewWorkspaceModulePlan,
    held: { full: GrantedModuleId[]; readOnly: GrantedModuleId[]; unseated?: GrantedModuleId[] },
): NewWorkspaceModuleAccess {
    if (!plan.kept.includes(m)) return 'SWITCHED_OFF';
    if (held.full.includes(m)) return 'FULL';
    if (held.readOnly.includes(m)) return 'READ_ONLY';
    if (held.unseated?.includes(m)) return 'NEEDS_SEAT';
    return 'NOT_HELD';
}

/**
 * Create a tenant linked to the org named on `ctx`.
 *
 * Permission is asserted HERE as well as at the route. This used to say the
 * caller "must have already passed the check at the route layer" — which was
 * true and load-bearing in the wrong direction: it meant a non-HTTP caller
 * created a tenant, provisioned every org admin into it and minted a DEK with
 * no check at all.
 */
export async function createTenantUnderOrg(
    ctx: OrgContext,
    input: CreateTenantUnderOrgInput,
): Promise<CreateTenantUnderOrgResult> {
    // Creating is `canCreateTenants`: an owner, or an audit firm's admin (1a).
    // Removing stays `canManageTenants`, below.
    if (!ctx.permissions.canCreateTenants) {
        throw forbidden('You do not have permission to create workspaces in this organization');
    }
    const name = input.name.trim();
    const yearEnd = financialYearEndColumnsForNewWorkspace(input.financialYearEnd);
    const slug = input.slug.trim().toLowerCase();

    let tenantId = '';
    let tenantName = name;
    let tenantSlug = slug;
    let plan: NewWorkspaceModulePlan | null = null;

    try {
        await prisma.$transaction(async (tx) => {
            // The modules first, under the organization's grant lock: a
            // module it does not hold refuses the whole creation (P12.3b).
            const modulePlan = await planNewWorkspaceModulesInTx(tx, {
                organizationId: ctx.organizationId,
                chosen: input.modules ?? null,
            });
            const { wrapped } = generateAndWrapDek();
            const tenant = await tx.tenant.create({
                data: {
                    name,
                    slug,
                    organizationId: ctx.organizationId,
                    encryptedDek: wrapped,
                    ...yearEnd,
                },
                select: { id: true, name: true, slug: true },
            });
            tenantId = tenant.id;
            tenantName = tenant.name;
            tenantSlug = tenant.slug;

            // OWNER membership for the creator. provisionedByOrgId is
            // intentionally NOT set here — this is a manually-granted
            // membership that survives the creator's potential later
            // removal from ORG_ADMIN status.
            await tx.tenantMembership.create({
                data: {
                    tenantId: tenant.id,
                    userId: ctx.userId,
                    role: 'OWNER',
                    status: 'ACTIVE',
                    // The creator belongs here by their own act.
                    acceptedAt: new Date(),
                },
            });

            await tx.tenantOnboarding.create({
                data: { tenantId: tenant.id },
            });

            await applyNewWorkspaceModulesInTx(tx, { tenantId: tenant.id, plan: modulePlan });
            plan = modulePlan;
            // The stated budget, not Prisma's: its 2 seconds to start a
            // transaction are too few for the first connection of a cold
            // process on a busy machine.
        }, TENANT_TX_OPTIONS);
    } catch (err) {
        // Translate the Prisma unique-violation on Tenant.slug into a
        // friendlier 409. Other Prisma errors bubble as-is for the API
        // wrapper to render.
        if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
        ) {
            throw new ConflictError(
                `A tenant with slug '${slug}' already exists`,
            );
        }
        throw err;
    }

    // Auto-provision OTHER ORG_ADMINs into the new tenant. The creator
    // already has OWNER (higher than ADMIN) — skipDuplicates skips
    // them. Other admins get ADMIN rows tagged with provisionedByOrgId.
    let provisionedAdmins = 0;
    try {
        const result = await provisionAllOrgAdminsToTenant(
            ctx.organizationId,
            tenantId,
        );
        provisionedAdmins = result.created;
    } catch (err) {
        // Provisioning failure is logged but doesn't roll back the
        // tenant creation — the tenant is real and usable; the missing
        // ADMIN rows can be backfilled by re-running provisioning
        // (it's idempotent). Operator visibility via the structured log.
        logger.warn('org-tenants.provision_after_create_failed', {
            component: 'org-tenants',
            organizationId: ctx.organizationId,
            tenantId,
            requestId: ctx.requestId,
            error: err instanceof Error ? err.message : String(err),
        });
    }

    const decided = plan as NewWorkspaceModulePlan | null;
    let access: NewWorkspaceAccessReview | null = null;
    if (decided) {
        await auditNewWorkspaceModuleChoice(ctx, { tenantId, tenantSlug, plan: decided });
        try {
            const held = await readModuleAccess(
                { id: tenantId, slug: tenantSlug, organizationId: ctx.organizationId },
                { userId: ctx.userId },
            );
            access = {
                mode: decided.mode,
                creatorRole: 'OWNER',
                provisionedAdmins,
                modules: decided.granted.map((m) => ({ module: m, access: moduleAccessOf(m, decided, held) })),
            };
        } catch (err) {
            // The workspace is created as chosen; only the review is missing.
            logger.warn('org-tenants.access_review_failed', {
                component: 'org-tenants',
                organizationId: ctx.organizationId,
                tenantId,
                requestId: ctx.requestId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    logger.info('org-tenants.created', {
        component: 'org-tenants',
        organizationId: ctx.organizationId,
        tenantId,
        slug: tenantSlug,
        creatorUserId: ctx.userId,
        provisionedAdmins,
        modulesKept: decided?.kept.length ?? null,
        requestId: ctx.requestId,
    });

    return {
        tenant: { id: tenantId, name: tenantName, slug: tenantSlug },
        provisionedAdmins,
        access,
    };
}

/**
 * Org-tenant management requires `canManageTenants`.
 *
 * ADDED alongside the route gate, not moved from it. Before this, the check
 * lived ONLY at the route handler, so any non-HTTP caller — a job, a script,
 * the MCP surface — reached `deleteTenantUnderOrg` with no permission check at
 * all. Replacing the route check with `requireOrgPermission` without this
 * would have removed the only check there was: a defence-in-depth regression
 * wearing a refactor's clothes.
 */
function assertCanManageOrgTenants(ctx: OrgContext): void {
    if (!ctx.permissions.canManageTenants) {
        throw forbidden(
            'You do not have permission to manage tenants in this organization',
        );
    }
}

/**
 * Soft-delete ("remove") a tenant from the org admin panel.
 *
 * Sets `Tenant.deletedAt`, which the tenant resolver (getTenantContext →
 * 404), the portfolio + org tenant listings, the tenant picker, and the
 * JWT membership claims all filter on — so the tenant becomes
 * inaccessible immediately, everywhere, while its data is retained for
 * compliance and a possible restore. A hard purge (wiping the tenant's
 * rows) is a separate, deliberate operation and is NOT done here.
 *
 * AND REVOKES THE MEMBERSHIPS, in the same transaction (#2747). The
 * paragraph above was a claim about every CURRENT query, not about the
 * grants themselves: `deletedAt` makes the tenant inaccessible only for
 * as long as every future reader remembers the filter, and in the
 * meantime the rows saying "this user may enter this tenant" survive the
 * whole 90-day retention window — 113 of them, when this was measured.
 * A grant that outlives the thing it grants access to is a finding, not
 * a formality; revoking it at deletion time removes the dependency on
 * everyone else's `WHERE` clause.
 *
 * Revocation is a STATUS change (`DEACTIVATED` + `deactivatedAt`), the
 * same shape `deactivateTenantMember` writes in `tenant-admin.ts` — one
 * seam for "this membership no longer grants access", not two.
 *
 * THERE IS NO RESTORE COUNTERPART, and that is why this is safe to do
 * unconditionally. `restoreEntity` in `soft-delete-operations.ts` covers
 * twelve models and `Tenant` is not one of them; nothing in `src/` or
 * `scripts/` clears `Tenant.deletedAt`. A tenant is un-deleted today by a
 * hand-written UPDATE, and whoever writes it must now reactivate the
 * memberships too. If a real restore path is ever built, it belongs
 * beside this function and it owns that half.
 *
 * Org-scoped: only a tenant that belongs to THIS org (and isn't already
 * removed) can be deleted — a foreign / unknown id is a `notFound`, so
 * an org admin can never reach across into another org's tenant.
 *
 * Permission is asserted HERE as well as at the route. This used to read
 * "the caller MUST have passed the `canManageTenants` check at the route
 * layer", which stopped being true in this diff: the route gate became
 * `requireOrgPermission` so denials are audited, and
 * `assertCanManageOrgTenants` above now covers every non-HTTP caller.
 */
export async function deleteTenantUnderOrg(
    ctx: OrgContext,
    tenantId: string,
): Promise<{ tenant: { id: string; slug: string; name: string } }> {
    assertCanManageOrgTenants(ctx);
    const tenant = await prisma.tenant.findFirst({
        where: {
            id: tenantId,
            organizationId: ctx.organizationId,
            deletedAt: null,
        },
        select: { id: true, slug: true, name: true },
    });
    if (!tenant) {
        throw notFound('Tenant not found in this organization');
    }

    // ONE TRANSACTION, because the half-state is the thing to avoid.
    //
    // A soft-delete that commits while the revocation fails leaves a tenant
    // that every view hides and 113 memberships that still grant access —
    // and `Tenant.deletedAt` is exactly what makes that invisible, because
    // the tenant no longer appears on any surface an admin could use to
    // notice. The reverse order fails safe by comparison (access revoked,
    // tenant still listed), but neither half alone is the operation.
    //
    // THE ORDER IS LOAD-BEARING, and not for style. The
    // `tenant_membership_last_owner_guard` trigger raises P0001 on any UPDATE
    // that deactivates a tenant's last ACTIVE OWNER — which is precisely what
    // the second statement does. Migration `20260922200000_last_owner_guard_
    // allows_purge` exempts a tenant whose `deletedAt IS NOT NULL`, so the
    // soft-delete MUST already have run when the membership UPDATE fires. Swap
    // those two and every tenant deletion aborts on the trigger — and a unit
    // test with a mocked client stays green, because a mock has no triggers.
    //
    // THE INTERACTIVE FORM, not `$transaction([...])` (#3173). The array form
    // can only hold prebuilt Prisma promises, and the audit append below is a
    // function that needs the open transaction handed to it. Sequencing is
    // unchanged: an array runs its entries in order, and so do these awaits.
    const revokedAt = new Date();
    // Read before the memberships are deactivated below: how far the removal
    // may reach each person is a fact about the workspace they still belong to.
    const members = await prisma.tenantMembership.findMany({
        where: { tenantId: tenant.id },
        select: { userId: true },
    });
    const reach = await splitByReach(tenant.id, members.map((m) => m.userId));
    const revoked = await prisma.$transaction(async (tx) => {
        await tx.tenant.update({
            where: { id: tenant.id },
            data: { deletedAt: revokedAt },
        });

    // REVOKED, NOT ERASED. This usecase's docstring promises the data is
    // "retained for compliance and a possible restore", and "who had
    // access to this tenant, and until when?" is a question an auditor
    // asks about a tenant that has been removed. A `deleteMany` here
    // would answer it with silence.
    //
    // ONLY THE ROWS THAT STILL GRANT ACCESS. `deactivatedAt` is evidence
    // of when access actually ended, so a row already carrying one must
    // keep it — overwriting a months-old revocation with today's date
    // would forge the record. `REMOVED` is excluded for the same reason:
    // it is a terminal state `resolveTenantContext` already refuses, and
    // rewriting it to DEACTIVATED loses which of the two happened.
    // ACTIVE and INVITED are what `src/lib/tenant-context.ts` lets
    // through, so they are exactly the live grants.
        const revokedMemberships = await tx.tenantMembership.updateMany({
            where: { tenantId: tenant.id, status: { in: ['ACTIVE', 'INVITED'] } },
            data: { status: 'DEACTIVATED', deactivatedAt: revokedAt },
        });
        // What was given to a membership ends with it, so a workspace restored
        // by hand comes back with none of it. The row below names, by user id,
        // what each person held. No auditor agent is reported: the workspace
        // its finding would be read in is gone.
        const ended = await clearStandingInTx(tx, { tenantId: tenant.id });
        // And whatever anybody made that opens the workspace: none of it works
        // in a removed one, and none of it comes back with a restored one.
        const accessStopped = await stopLeaverAccessInTx(tx, ctx, { tenantIds: [tenant.id] });

    /*
        THIRD: invalidate every affected session (#3166).

        Without this the removal is invisible to anyone already signed in.
        Tenant memberships are baked into the JWT at sign-in — `auth.ts`
        filters `tenant: { deletedAt: null }` when it MINTS the token, and
        never again — so a member keeps seeing the removed tenant in their
        workspace switcher until they happen to sign out. Observed in
        production: three tenants removed on 2026-09-09 were still listed
        in the switcher on 2026-10-04.

        `sessionVersion` is compared per request in `auth.ts`, so bumping it
        forces the next request to re-mint from the database, where both
        filters above now apply.

        Inside the SAME transaction, so a session cannot survive a removal
        that committed. Scoped to users who hold a membership in THIS tenant —
        `updateMany` with no filter would log out the entire installation —
        and, of those, to the ones this workspace may reach everywhere
        (`splitByReach`). A person who never joined it themselves and works
        for another customer keeps those sign-ins: only the ones opened for
        this workspace end. Their token drops the workspace at its next
        re-read of the memberships, and every server gate refuses it already.

        NOT `revokeAllTenantSessions`: that helper requires a tenant-scoped
        context with `canAdmin`, and this runs in an ORG context where the
        caller is an org admin who may hold no membership in the tenant at
        all. Reaching for it would mean fabricating a context to satisfy a
        permission check that has already been made at the route.
    */
        await tx.user.updateMany({
            where: { id: { in: reach.everywhere } },
            data: { sessionVersion: { increment: 1 } },
        });
        await tx.userSession.updateMany({
            where: { tenantId: tenant.id, userId: { in: reach.thisWorkspace }, revokedAt: null },
            data: { revokedAt, revokedReason: `admin:workspace-removed:${ctx.userId}` },
        });

        /*
            AND SWITCHES OFF ITS INTEGRATIONS (#5017). The nightly dispatchers
            pick connections across every tenant, and they used to filter on
            `isEnabled` alone, so a removed workspace went on calling its
            customer's directory, HRIS and cloud accounts every night until the
            purge 90 days later. They now skip a deleted tenant too; this is the
            other half, for the same reason the memberships are revoked above:
            a removal should not depend on every future reader's WHERE clause.
            Only enabled rows are touched, so the count says what was live.
            Whoever restores a tenant by hand re-enables what it still needs.
        */
        const disabledConnections = await tx.integrationConnection.updateMany({
            where: { tenantId: tenant.id, isEnabled: true },
            data: { isEnabled: false },
        });

        /*
            FOURTH: revoke the SCIM tokens (#5184).

            The same reasoning as the connections above, for the other machine
            credential. The holder is the customer's identity provider, which
            keeps pushing on its own schedule: a live token let a removed
            workspace go on serving `GET /api/scim/v2/Users`, and let `POST` /
            `PATCH {active: true}` RE-ACTIVATE the memberships the step above
            just deactivated — overwriting the access record this removal exists
            to preserve.

            `authenticateScimRequest` now refuses a deleted tenant outright, so
            this is defence in depth rather than the only barrier. It is still
            worth doing: it makes the credential's state match reality for
            anybody reading the token list, and the count below puts "what was
            live when the workspace was removed" on the audit trail, which is
            the question this transaction exists to answer.

            Only unrevoked rows are touched, so the count says what was live —
            and an already-revoked token keeps its original `revokedAt` rather
            than having its history rewritten by this one.
        */
        const revokedScimTokens = await tx.tenantScimToken.updateMany({
            where: { tenantId: tenant.id, revokedAt: null },
            data: { revokedAt },
        });

        /*
            FIFTH: the audit entry, and it is the reason this is one
            transaction rather than a batch (#3173).

            Removing a tenant takes an entire customer's workspace off every
            surface in the product, and until now it was recorded NOWHERE.
            Measured on production 2026-10-04: nine tenants carry a `deletedAt`
            and neither audit chain has a single row for any of them —
            `AuditLog` 3,714 rows, `OrgAuditLog` 82, `AuditOutbox` 0. The only
            trace was a `logger.info` line in container stdout, which the next
            deploy discarded. In a compliance product, "who removed this tenant
            and when" is the shape of question the trail exists to answer.

            The absence was not an oversight in one place. `OrgAuditAction` has
            no member for tenant creation or deletion at all, while a REFUSED
            attempt has been audited since #2147 (`ORG_AUTHZ_DENIED`): the
            denial was recorded and the act was not.

            WHY THE PER-TENANT CHAIN RATHER THAN THE ORG CHAIN. `AuditLog.
            tenantId` is satisfiable here — the tenant row survives a
            soft-delete, so the FK holds — and that chain already records the
            tenant's birth (`TENANT_SEEDED`). Ending it with a removal makes the
            tenant's own history readable start to finish. The org chain cannot
            do this atomically in any case: `appendOrgAuditEntry` opens its own
            `$transaction` for a per-org advisory lock, so it cannot join this
            one, and an after-the-fact best-effort append is exactly the
            half-state this comment opens by refusing. An org-level entry is
            still worth adding and is a separate change, because it needs a
            Prisma enum member and a migration.

            `appendAuditEntryWithin` is the sanctioned seam: its
            `AuditAppendClient` is documented as satisfied by an interactive
            `PrismaTx` precisely so a caller can append inside a transaction it
            already owns, and `dsar-erasure` already does. It takes the
            per-tenant advisory lock, so that lock is now held for the remainder
            of this transaction — three indexed statements against one tenant,
            which is cheap beside a deletion nothing records.

            LAST, so it fails closed. If the append cannot be written the whole
            removal rolls back, and no workspace disappears unrecorded. The
            reverse — a row claiming a deletion that then rolled back — would
            put a false entry on a hash chain, which is worse than none.
        */
        await appendAuditEntryWithin(tx, {
            tenantId: tenant.id,
            userId: ctx.userId,
            actorType: 'USER',
            entity: 'Tenant',
            entityId: tenant.id,
            action: 'TENANT_REMOVED',
            details: `Tenant "${tenant.name}" (${tenant.slug}) removed from organization`,
            detailsJson: {
                category: 'entity_lifecycle',
                operation: 'soft_delete',
                entityName: tenant.name,
                summary: `Tenant ${tenant.slug} removed from the organization`,
                // The number the operator asks about next, and the one the
                // `logger.info` line below has always carried.
                revokedMemberships: revokedMemberships.count,
                disabledConnections: disabledConnections.count,
                revokedScimTokens: revokedScimTokens.count,
                ...(ended.length > 0
                    ? { standingCleared: ended.map((held) => ({ userId: held.userId, ...clearedCodes(held) })) }
                    : {}),
                ...(accessStopped.length > 0
                    ? { accessStopped: accessStopped.map(({ userId, stopped }) => ({ userId, stopped })) }
                    : {}),
            },
            requestId: ctx.requestId,
        });

        return revokedMemberships;
    });

    // Resolve plan for the KPI label. Self-hosted is always ENTERPRISE —
    // skip the BillingAccount lookup entirely in that mode.
    let plan: Plan = 'ENTERPRISE';
    if (getBillingMode() === 'SAAS') {
        const acct = await prisma.billingAccount.findUnique({
            where: { tenantId: tenant.id },
            select: { plan: true },
        });
        plan = (acct?.plan ?? 'FREE') as Plan;
    }
    /*
        THE READABLE RECORD (#3173), and it is not a second copy of the durable one.

        The `TENANT_REMOVED` entry above commits inside the delete transaction, so
        the removal cannot happen without it. What it cannot do is be READ:
        `resolveTenantContext` throws notFound on `deletedAt` and its own comment
        calls itself "the single authoritative gate — every /t and /api/t request
        resolves through here", so the moment this commits, all 59 route groups
        under /api/t 404 for this tenant — including its own audit-log route. The
        durable record becomes reachable by direct database query and nothing else.

        The org audit log is the only surface that still answers for a tenant that
        no longer exists, which is what this entry is for.

        AFTER THE TRANSACTION, AND BEST-EFFORT, both by necessity rather than
        choice. `appendOrgAuditEntry` opens its own `$transaction` for a per-org
        advisory lock and a chain-head read, so it cannot join the one above — an
        interactive `Prisma.TransactionClient` has no `$transaction`. That makes
        this the weaker of the two records, and the ordering follows from which
        way each should fail: the durable entry goes last INSIDE the transaction so
        a failure aborts the removal, while this one must not, because the removal
        has already committed and throwing here would report failure for work that
        succeeded — the exact defect #3175 fixed in the module toggle.

        So the guarantee is layered rather than uniform: the removal never happens
        unrecorded, and the org surface gets the entry unless the org chain is
        unavailable, in which case the warning below says so and the durable record
        still exists.
    */
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: 'ORG_TENANT_DELETED',
            // No target USER — the target is a tenant, and `targetUserId` is for
            // the member-lifecycle actions. The tenant is named in detailsJson.
            targetUserId: null,
            detailsJson: {
                tenantId: tenant.id,
                slug: tenant.slug,
                name: tenant.name,
                revokedMemberships: revoked.count,
            },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('org-audit.emit_failed', {
            component: 'org-tenants',
            organizationId: ctx.organizationId,
            action: 'ORG_TENANT_DELETED',
            tenantId: tenant.id,
            error: err instanceof Error ? err.message : String(err),
        });
    }

    recordTenantDeleted({ plan, reason: 'org_admin_delete' });

    logger.info('org-tenants.deleted', {
        component: 'org-tenants',
        organizationId: ctx.organizationId,
        tenantId: tenant.id,
        slug: tenant.slug,
        deletedByUserId: ctx.userId,
        revokedMemberships: revoked.count,
        requestId: ctx.requestId,
    });

    return { tenant };
}

// ─── An audit firm's clients (Infleqt Audit 1a) ─────────────────────

/** One client of an audit firm, as its Clients page lists it. */
export interface FirmClientRow {
    tenantId: string;
    name: string;
    slug: string;
    /** Month 1-12 and day, or null while nobody has set it. */
    financialYearEnd: { month: number; day: number } | null;
    createdAt: string;
}

export interface FirmClientList {
    rows: FirmClientRow[];
    /** True when the firm has more clients than one page reads. */
    truncated: boolean;
}

/** A firm with more clients than this sees the first page and is told so. */
export const FIRM_CLIENTS_PAGE = 500;

/**
 * The workspaces under an audit firm, newest first: its clients. A partner
 * or manager (the firm's Owners and Admins) reads every client; a staff
 * member reads only the clients they hold a membership of (1b). Opening a
 * client still takes a membership of that workspace.
 *
 * Read one past the page so truncation is a fact held, not guessed.
 */
export async function listFirmClients(ctx: OrgContext): Promise<FirmClientList> {
    // A staff auditor sees the clients they are on and no others (owner
    // decision 20, Infleqt Audit 1b); a partner or manager sees every client.
    const staffOnly = !isOrgAdminTier(ctx.orgRole);
    const found = await prisma.tenant.findMany({
        where: {
            organizationId: ctx.organizationId,
            deletedAt: null,
            ...(staffOnly ? { memberships: { some: { userId: ctx.userId, status: 'ACTIVE' } } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: FIRM_CLIENTS_PAGE + 1,
        select: {
            id: true,
            name: true,
            slug: true,
            createdAt: true,
            financialYearEndMonth: true,
            financialYearEndDay: true,
        },
    });
    return {
        truncated: found.length > FIRM_CLIENTS_PAGE,
        rows: found.slice(0, FIRM_CLIENTS_PAGE).map((t) => ({
            tenantId: t.id,
            name: t.name,
            slug: t.slug,
            financialYearEnd: financialYearEndOf(t.financialYearEndMonth, t.financialYearEndDay),
            createdAt: t.createdAt.toISOString(),
        })),
    };
}


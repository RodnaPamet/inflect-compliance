/**
 * Epic O-2 — organization member management.
 *
 * Three operations:
 *   1. `addOrgMember` — create OrgMembership; if role=ORG_ADMIN, fan
 *      out ADMIN memberships into every child tenant.
 *   2. `removeOrgMember` — fan in the deprovision (delete only auto-
 *      provisioned rows), then delete the OrgMembership, in one
 *      transaction. Manually-granted tenant memberships survive.
 *   3. `changeOrgMemberRole` — atomic ORG_READER ↔ ORG_ADMIN transition
 *      that pairs the role UPDATE with the matching tenant fan-out
 *      (promotion) or fan-in (demotion) inside one transaction. No
 *      remove-and-readd window, no half-state if either side fails.
 *
 * All three operations are idempotent (the underlying provisioning
 * service is). Callers must have passed `canManageMembers` at the
 * route layer; this usecase doesn't re-derive the permission.
 *
 * ## Audit trail (durable, per-tenant)
 *
 * Org membership lifecycle changes that affect TenantMembership rows
 * are persisted as `AuditLog` entries via `appendAuditEntry`. The
 * AuditLog table is tenant-scoped (`tenantId` is required), so one
 * audit row is written PER tenant whose access actually changed:
 *
 *   - `ORG_ADMIN_PROVISIONED`   — written for each tenant where the
 *                                   user gained ADMIN access (admin
 *                                   added; reader → admin promotion).
 *   - `ORG_ADMIN_DEPROVISIONED` — written for each tenant where an
 *                                   auto-provisioned ADMIN row was
 *                                   deleted (admin removed; admin →
 *                                   reader demotion). Manual rows are
 *                                   excluded from the predicate so
 *                                   they never trigger an audit row.
 *   - `FIRM_STAFF_UNASSIGNED`   — written for each client an audit
 *                                   firm's member was taken off on
 *                                   leaving it or becoming its staff.
 *   - `FIRM_CLIENT_OWNERSHIP_HANDED_OVER` — the same, for each client
 *                                   they owned.
 *
 * What was given to a membership that ends goes with it, and the row names
 * it (`standingCleared`, `usecases/membership-standing.ts`).
 *
 * Tenants with no access change (pre-existing manual membership;
 * reader add/remove with no fan-out; same-role no-op) get NO audit
 * row. The audit log records the actual access transition, not the
 * org-level intent. Structured `logger.info` calls remain as
 * supplementary observability but are no longer the load-bearing
 * compliance evidence.
 *
 * ## Last-ORG_ADMIN guard
 *
 * Removing — or demoting — the last ORG_ADMIN of an org would orphan
 * it (no one left to manage tenants/members). Both `removeOrgMember`
 * and `changeOrgMemberRole` enforce the guard at the usecase layer, and
 * the last ORG_OWNER is also held by the `org_membership_last_owner_guard`
 * trigger. Each re-checks its counts inside its transaction AFTER taking
 * the organization's advisory lock (`org-owner:<id>`, the key the trigger
 * takes too): without it two owners demoting each other at once each
 * counted the other as still an owner and both committed (#5373).
 */

import {
    handOverLeaverClientOwnership,
    leaverClientsWhere,
    releaseFirmStaffAssignments,
    releaseLeaverClients,
    staffAssignmentsWhere,
    type ClientOwnershipHandover,
    type ReleasedAssignment,
} from './firm-client-team';
import { withdrawLeaverInvitesInTx, type WithdrawnInvite } from './tenant-invites';
import { countSentOrgInvites, revokeSentOrgInvitesInTx, withdrawLeaverOrgInvitesInTx } from './org-invites';
import { lockOrgMembership } from './org-membership-lock';
import {
    readOrgStandingInTx,
    reportAuditorsAcrossInTx,
    standingClearedDetails,
    type HeldStanding,
} from './membership-standing';
import { recordStoppedAccessAcross, stopLeaverAccessInTx, type StoppedAccess } from './leaver-access';
import { previewOf } from './leaver-access-views';
import type { LeaverAccessPreview } from '@/lib/leaver-access/kinds';
import prisma from '@/lib/prisma';
import {
    provisionOrgAdminToTenants,
    deprovisionOrgAdmin,
    fanOutWhere,
    type ProvisionResult,
    type DeprovisionResult,
} from './org-provisioning';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors/types';
import { ORG_ADMIN_TIER_ROLES, isOrgAdminTier, isOrgOwner, orgRoleRank } from '@/lib/org-roles';
import { hashForLookup } from '@/lib/security/encryption';
import type { OrgContext } from '@/app-layer/types';
import { forbidden } from '@/lib/errors/types';
import { OrgAuditAction, type OrgRole, type Prisma } from '@prisma/client';
import { logger } from '@/lib/observability/logger';
import { appendAuditEntry } from '@/lib/audit';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';

// ── Audit fan-out helper ──────────────────────────────────────────────

// Per-tenant fan-out action strings written into the per-tenant
// AuditLog chain. Distinct from the Epic B `OrgAuditAction` Prisma
// enum (imported above), which targets the org-scoped `OrgAuditLog`.
type TenantFanoutAuditAction =
    | 'ORG_ADMIN_PROVISIONED'
    | 'ORG_ADMIN_DEPROVISIONED'
    | 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER'
    | 'FIRM_STAFF_UNASSIGNED';
type OrgAuditSource =
    | 'org_member_added'
    | 'org_member_removed'
    | 'org_member_promoted'
    | 'org_member_demoted';

/**
 * Fan an `ORG_ADMIN_*` audit event out to every tenant where the
 * target user's access actually changed. Best-effort: a single
 * tenant's audit failure does not poison the rest, and a missed row
 * is recoverable via the chain-verification job. Each
 * `appendAuditEntry` call is per-tenant serialised behind an
 * advisory lock so the hash chain in each affected tenant stays
 * intact.
 *
 * Called AFTER the membership operation (and any wrapping
 * transaction) commits — same lifecycle as `events/audit.ts:logEvent`.
 * If the caller's transaction rolls back, this helper isn't reached
 * and no audit row is written.
 */
async function emitOrgMembershipAudit(
    ctx: OrgContext,
    args: {
        action: TenantFanoutAuditAction;
        sourceAction: OrgAuditSource;
        targetUserId: string;
        tenantIds: ReadonlyArray<string>;
        previousOrgRole?: OrgRole;
        newOrgRole?: OrgRole;
        /** Per-tenant details beside the shared ones: the 1H handover's new owner, what a membership held. */
        perTenant?: ReadonlyMap<string, Record<string, unknown>>;
    },
): Promise<void> {
    if (args.tenantIds.length === 0) return;

    const detailsJson = {
        category: 'access' as const,
        event: args.action,
        targetUserId: args.targetUserId,
        operation: args.sourceAction,
        sourceAction: args.sourceAction,
        orgSlug: ctx.orgSlug,
        organizationId: ctx.organizationId,
        ...(args.previousOrgRole ? { previousOrgRole: args.previousOrgRole } : {}),
        ...(args.newOrgRole ? { newOrgRole: args.newOrgRole } : {}),
    };

    await Promise.all(
        args.tenantIds.map((tenantId) =>
            appendAuditEntry({
                tenantId,
                userId: ctx.userId,
                actorType: 'USER',
                entity: 'TenantMembership',
                entityId: args.targetUserId,
                action: args.action,
                detailsJson: { ...detailsJson, ...(args.perTenant?.get(tenantId) ?? {}) },
                requestId: ctx.requestId,
            }).catch((err: unknown) => {
                logger.warn('org-members.audit_emit_failed', {
                    component: 'org-members',
                    tenantId,
                    targetUserId: args.targetUserId,
                    action: args.action,
                    error: err instanceof Error ? err.message : String(err),
                });
            }),
        ),
    );
}

// ── Org-level audit emission helper ───────────────────────────────────

/**
 * Append a row to the org-scoped audit chain (`OrgAuditLog`). Epic B
 * requires every privilege-affecting org mutation to leave an
 * immutable, hash-chained record at the org level — this helper is
 * the single emission point.
 *
 * Best-effort by design (mirrors `emitOrgMembershipAudit`): the
 * privilege change has already committed by the time this runs, so a
 * write failure here can NOT roll the change back. We log the failure
 * structurally; the chain-verification job picks up the gap. Failing
 * the user-facing operation would be worse than a recoverable audit
 * gap (the privilege change is durable; the audit row can be
 * backfilled).
 */
async function emitOrgAudit(
    ctx: OrgContext,
    args: {
        action: OrgAuditAction;
        targetUserId: string | null;
        detailsJson: Record<string, unknown>;
    },
): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: args.action,
            targetUserId: args.targetUserId,
            detailsJson: args.detailsJson,
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('org-audit.emit_failed', {
            component: 'org-members',
            organizationId: ctx.organizationId,
            action: args.action,
            targetUserId: args.targetUserId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

// ── listOrgMembers ────────────────────────────────────────────────────

export interface OrgMemberRow {
    membershipId: string;
    userId: string;
    role: OrgRole;
    /** ISO timestamp — when the OrgMembership row was created. */
    joinedAt: string;
    user: {
        id: string;
        email: string;
        name: string | null;
    };
}

/**
 * Returns the org's full member list with user identity, role, and
 * joined timestamp. Read-only — used by the org members management
 * page. Caller must have passed `canManageMembers` at the route /
 * page layer; this usecase does not re-derive permission since the
 * member list is by-design visible to anyone managing the org.
 *
 * Sorted: ORG_ADMIN first (most-likely target of admin management
 * decisions), then ORG_READER, alphabetical by email within each
 * bucket. Stable across reloads.
 */
export async function listOrgMembers(
    ctx: OrgContext,
): Promise<OrgMemberRow[]> {
    const memberships = await prisma.orgMembership.findMany({
        where: { organizationId: ctx.organizationId },
        select: {
            id: true,
            userId: true,
            role: true,
            createdAt: true,
            user: { select: { id: true, email: true, name: true } },
        },
    });

    return memberships
        .map(
            (m): OrgMemberRow => ({
                membershipId: m.id,
                userId: m.userId,
                role: m.role,
                joinedAt: m.createdAt.toISOString(),
                user: m.user,
            }),
        )
        .sort((a, b) => {
            // Owner, then admin, then reader, so the most-actionable rows sit
            // at the top of the table (#4576).
            const byRank = orgRoleRank(a.role) - orgRoleRank(b.role);
            if (byRank !== 0) return byRank;
            return a.user.email.localeCompare(b.user.email);
        });
}

// ── addOrgMember ──────────────────────────────────────────────────────

export interface AddOrgMemberInput {
    /** Target user — looked up by email. Created as a placeholder if
     *  no user row matches yet. */
    userEmail: string;
    role: OrgRole;
}

export interface AddOrgMemberResult {
    membership: {
        id: string;
        organizationId: string;
        userId: string;
        role: OrgRole;
    };
    user: { id: string; email: string };
    /** Provisioning fan-out result, populated only when role === ORG_ADMIN. */
    provision?: ProvisionResult;
}

export async function addOrgMember(
    ctx: OrgContext,
    input: AddOrgMemberInput,
): Promise<AddOrgMemberResult> {
    // FIRST, above validation. A caller who may not manage members must get the
    // same refusal whether or not their payload is well-formed — otherwise the
    // 400/403 split tells them which fields exist.
    assertCanManageOrgMembers(ctx);
    const email = input.userEmail.trim().toLowerCase();
    if (!email) {
        throw new ValidationError('userEmail is required');
    }
    // The usecase, not only the route's schema, holds the roles a direct add
    // may write: ORG_OWNER has no writer in deploy 1 of #4576, and a caller
    // that bypasses the route must not become the first.
    if (input.role !== 'ORG_ADMIN' && input.role !== 'ORG_READER') {
        throw new ValidationError(
            `Invalid role '${String(input.role)}' — must be ORG_ADMIN or ORG_READER`,
        );
    }

    // Find-or-create the User row. Mirrors `createTenantWithOwner` —
    // a placeholder lets an admin add a member by email before that
    // user has signed in for the first time.
    const emailHash = hashForLookup(email);
    const user = await prisma.user.upsert({
        where: { emailHash },
        update: {},
        create: { email, emailHash },
        select: { id: true, email: true },
    });

    // Fail loud if the user is already a member rather than silently
    // accepting an idempotent overwrite. Role changes need a separate
    // flow (out of scope here) to avoid surprising re-provisioning.
    const existing = await prisma.orgMembership.findUnique({
        where: {
            organizationId_userId: {
                organizationId: ctx.organizationId,
                userId: user.id,
            },
        },
        select: { role: true },
    });
    if (existing) {
        throw new ConflictError(
            `User is already a member of this organization (role=${existing.role})`,
        );
    }

    // No `acceptedAt`: an administrator adds them, they have not joined
    // themselves (`@/lib/auth/membership-agreement`).
    const membership = await prisma.orgMembership.create({
        data: {
            organizationId: ctx.organizationId,
            userId: user.id,
            role: input.role,
        },
        select: {
            id: true,
            organizationId: true,
            userId: true,
            role: true,
        },
    });

    let provision: ProvisionResult | undefined;
    if (input.role === 'ORG_ADMIN') {
        provision = await provisionOrgAdminToTenants(
            ctx.organizationId,
            user.id,
        );
        if (provision.tenantIds.length > 0) {
            await emitOrgMembershipAudit(ctx, {
                action: 'ORG_ADMIN_PROVISIONED',
                sourceAction: 'org_member_added',
                targetUserId: user.id,
                tenantIds: provision.tenantIds,
                newOrgRole: 'ORG_ADMIN',
            });
        }
    }

    // Epic B — durable org-scoped audit. ORG_MEMBER_ADDED records the
    // privilege grant itself; ORG_ADMIN_PROVISIONED_TO_TENANTS records
    // the fan-out as a SEPARATE event so an auditor can distinguish
    // "membership change" from "tenant access propagation". Both rows
    // chain into the same per-org ledger so reading them in
    // occurredAt order tells the full story.
    await emitOrgAudit(ctx, {
        action: OrgAuditAction.ORG_MEMBER_ADDED,
        targetUserId: user.id,
        detailsJson: {
            role: input.role,
            provisionedTenantCount: provision?.created ?? 0,
        },
    });
    if (provision && provision.created > 0) {
        await emitOrgAudit(ctx, {
            action: OrgAuditAction.ORG_ADMIN_PROVISIONED_TO_TENANTS,
            targetUserId: user.id,
            detailsJson: {
                trigger: 'org_member_added',
                tenantCount: provision.created,
                tenantIds: provision.tenantIds,
                role: 'ADMIN',
            },
        });
    }

    logger.info('org-members.added', {
        component: 'org-members',
        organizationId: ctx.organizationId,
        userId: user.id,
        role: input.role,
        provisionedTenants: provision?.created ?? 0,
        requestId: ctx.requestId,
    });

    return {
        membership,
        user: { id: user.id, email: user.email },
        provision,
    };
}

/** The rows of `held` for the workspaces whose membership ended. */
function heldIn(held: ReadonlyMap<string, HeldStanding>, tenantIds: readonly string[]): HeldStanding[] {
    return tenantIds.flatMap((tenantId) => held.get(tenantId) ?? []);
}

/** `perTenant` for the audit fan-out: what each ended membership held, beside `extra`. */
function perTenantOf(
    held: ReadonlyMap<string, HeldStanding>,
    tenantIds: readonly string[],
    extra: (tenantId: string) => Record<string, unknown> = () => ({}),
): Map<string, Record<string, unknown>> {
    return new Map(tenantIds.map((id) => [id, { ...extra(id), ...standingClearedDetails(held.get(id)) }]));
}

/**
 * An audit firm's own audit rows for the clients a person lost on leaving it,
 * or on becoming its staff: the memberships released, the clients they owned,
 * now another Owner's, and the invitations withdrawn.
 */
async function emitFirmClientAccessEnded(
    ctx: OrgContext,
    args: {
        sourceAction: OrgAuditSource;
        targetUserId: string;
        previousOrgRole: OrgRole;
        newOrgRole?: OrgRole;
        released: readonly ReleasedAssignment[];
        handedOver: readonly ClientOwnershipHandover[];
        withdrawn: readonly WithdrawnInvite[];
        held: ReadonlyMap<string, HeldStanding>;
    },
): Promise<void> {
    const { released, handedOver, withdrawn, held, ...shared } = args;
    const roleIn = new Map(released.map((r) => [r.tenantId, r.role]));
    const releasedIds = [...roleIn.keys()];
    await emitOrgMembershipAudit(ctx, {
        ...shared,
        action: 'FIRM_STAFF_UNASSIGNED',
        tenantIds: releasedIds,
        perTenant: perTenantOf(held, releasedIds, (id) => ({ role: roleIn.get(id) })),
    });
    const handedOverIds = handedOver.map((h) => h.tenantId);
    const promotedIn = new Set(handedOver.filter((h) => h.promoted).map((h) => h.tenantId));
    await emitOrgMembershipAudit(ctx, {
        ...shared,
        action: 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER',
        tenantIds: handedOverIds,
        perTenant: perTenantOf(held, handedOverIds, (id) => ({
            newOwnerUserId: promotedIn.has(id) ? ctx.userId : null,
        })),
    });
    for (const invite of withdrawn) {
        // The invitation by id, never its address (#5950).
        await appendAuditEntry({
            tenantId: invite.tenantId,
            userId: ctx.userId,
            actorType: 'USER',
            entity: 'TenantInvite',
            entityId: invite.inviteId,
            action: 'MEMBER_INVITE_REVOKED',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantInvite',
                operation: 'deleted',
                summary: 'Revoked invite',
                sourceAction: args.sourceAction,
                after: { inviteId: invite.inviteId, role: invite.role },
            },
            requestId: ctx.requestId,
        }).catch((err: unknown) => {
            logger.warn('org-members.audit_emit_failed', {
                component: 'org-members',
                tenantId: invite.tenantId,
                action: 'MEMBER_INVITE_REVOKED',
                error: err instanceof Error ? err.message : String(err),
            });
        });
    }
}

/** Entries of their own; how many invitations a leaver sent is theirs to decide, so past this one entry names the rest. */
const INVITE_ENTRIES_MAX = 100;

/** Each invitation to the organization that its sender's leaving ended, by id and never by address (#5950). */
async function emitSentInvitesRevoked(ctx: OrgContext, sentByUserId: string, revoked: ReadonlyArray<{ id: string; role: OrgRole }>, trigger: OrgAuditSource): Promise<void> {
    const entry = (detailsJson: Record<string, unknown>) =>
        emitOrgAudit(ctx, { action: OrgAuditAction.ORG_INVITE_REVOKED, targetUserId: null, detailsJson: { ...detailsJson, sentByUserId, trigger } });
    for (const invite of revoked.slice(0, INVITE_ENTRIES_MAX)) await entry({ inviteId: invite.id, role: invite.role });
    const rest = revoked.slice(INVITE_ENTRIES_MAX);
    if (rest.length > 0) await entry({ inviteIds: rest.map((invite) => invite.id) });
}

// ── removeOrgMember ───────────────────────────────────────────────────

export interface RemoveOrgMemberInput {
    /** Target user id. Email lookup is the caller's responsibility — a
     *  user with a stale email in the UI shouldn't accidentally remove
     *  someone else. */
    userId: string;
}

export interface RemoveOrgMemberResult {
    deletedMembershipId: string;
    /** Was the removed member an ORG_ADMIN? */
    wasOrgAdmin: boolean;
    /** Deprovision fan-in result, populated only when wasOrgAdmin. */
    deprovision?: DeprovisionResult;
    /** Audit firm only (1H): the clients the leaver owned, now owned by the remover or another Owner. */
    handedOver?: ClientOwnershipHandover[];
}

/**
 * Org membership changes require `canManageMembers`.
 *
 * ADDED alongside the route gate, not moved from it: the check lived only at
 * the route, so a non-HTTP caller reached this usecase with none at all.
 */
/**
 * An owner's membership is changed only by another owner (#4576), read as
 * `canManageOwners`. The refusal is audited, as the route-level refusals are.
 */
async function assertMayChangeOwnerRow(
    ctx: OrgContext,
    targetRole: OrgRole,
    targetUserId: string,
    verb: 'remove' | 'change',
): Promise<void> {
    if (!isOrgOwner(targetRole) || ctx.permissions.canManageOwners) return;
    await emitOrgAudit(ctx, {
        action: OrgAuditAction.ORG_AUTHZ_DENIED,
        targetUserId,
        detailsJson: { reason: 'OWNER_MEMBERSHIP_NEEDS_OWNER', verb, orgRole: ctx.orgRole },
    });
    throw forbidden("Only an organization owner can change an owner's membership.", {
        reason: 'OWNER_MEMBERSHIP_NEEDS_OWNER',
    });
}

/**
 * Serialise every change to an organization's owners and administrators
 * (#5373). Two owners demoting each other at once used to each count the
 * other as still an owner under READ COMMITTED, write different rows, and
 * both commit — leaving no owner. Taken before the counts, after the person's
 * own row (`org-membership-lock.ts`): a count that runs after this returns
 * reads the committed result of whichever change held it before. The key is
 * the one `check_not_last_org_owner` takes (migration 20261112130500), so the
 * trigger's re-entry is free and the two layers queue on one lock; `org-owner:`
 * is distinct from the org audit chain's `org:` key.
 */
async function lockOrgAdministrators(
    db: Pick<Prisma.TransactionClient, '$executeRawUnsafe'>,
    organizationId: string,
): Promise<void> {
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `org-owner:${organizationId}`);
}

/** Refuse a change that would leave the organization with no owner or admin. */
async function assertNotLastAdministrator(
    db: Pick<typeof prisma, 'orgMembership'>,
    ctx: OrgContext,
    verb: 'remove' | 'demote',
): Promise<void> {
    const adminCount = await db.orgMembership.count({
        where: {
            organizationId: ctx.organizationId,
            role: { in: [...ORG_ADMIN_TIER_ROLES] },
        },
    });
    if (adminCount <= 1) {
        // No "delete the organization" (#4848): there is no way to.
        throw new ConflictError(
            `Cannot ${verb} the last owner or admin of an organization. ` +
                'Make another member an admin first.',
            { reason: 'LAST_ORG_ADMIN' },
        );
    }
}

/** Refuse a change that would leave the organization with no owner (#4576). */
async function assertNotLastOwner(
    db: Pick<typeof prisma, 'orgMembership'>,
    ctx: OrgContext,
    verb: 'remove' | 'demote',
): Promise<void> {
    const owners = await db.orgMembership.count({
        where: { organizationId: ctx.organizationId, role: 'ORG_OWNER' },
    });
    if (owners <= 1) {
        // Plain words and a reason the page translates (#4848): the role's
        // stored value is not a word a person uses.
        throw new ConflictError(
            `Cannot ${verb} the last owner of an organization. Make another member an owner first.`,
            { reason: 'LAST_ORG_OWNER' },
        );
    }
}

/**
 * Lock the person's membership, first in the transaction
 * (`org-membership-lock.ts`), and refuse when it is no longer the one the
 * checks before the transaction read.
 */
async function lockMembershipAsRead(
    db: Prisma.TransactionClient,
    ctx: OrgContext,
    userId: string,
    role: OrgRole,
): Promise<void> {
    const now = await lockOrgMembership(db, ctx.organizationId, userId);
    if (!now) throw new NotFoundError('Org membership not found');
    if (now.role !== role) {
        throw new ConflictError('This member’s role has just changed. Reload the page and try again.', {
            reason: 'ORG_MEMBER_CHANGED_MEANWHILE',
        });
    }
}

/** Which transition a role change effects (#4576). The no-op is handled before this. */
function transitionOf(from: OrgRole, to: OrgRole): ChangeOrgMemberRoleTransition {
    if (from === 'ORG_READER') return to === 'ORG_OWNER' ? 'reader_to_owner' : 'reader_to_admin';
    if (to === 'ORG_READER') return 'admin_to_reader';
    return from === 'ORG_OWNER' ? 'owner_to_admin' : 'admin_to_owner';
}

function assertCanManageOrgMembers(ctx: OrgContext): void {
    if (!ctx.permissions.canManageMembers) {
        throw forbidden(
            'You do not have permission to manage members of this organization',
        );
    }
}

export async function removeOrgMember(
    ctx: OrgContext,
    input: RemoveOrgMemberInput,
): Promise<RemoveOrgMemberResult> {
    assertCanManageOrgMembers(ctx);
    const userId = input.userId?.trim();
    if (!userId) {
        throw new ValidationError('userId is required');
    }

    const membership = await prisma.orgMembership.findUnique({
        where: {
            organizationId_userId: {
                organizationId: ctx.organizationId,
                userId,
            },
        },
        select: { id: true, role: true },
    });
    if (!membership) {
        throw new NotFoundError('Org membership not found');
    }

    // An owner's membership is changed only by another owner (#4576).
    await assertMayChangeOwnerRow(ctx, membership.role, userId, 'remove');

    // Last-owner and last-administrator guards. If the target is the only
    // remaining owner, or administrator (owner or admin), refuse the removal —
    // orphaning the org breaks tenant/member management. Checked here for a
    // refusal that opens no transaction, and again under the lock below.
    if (isOrgOwner(membership.role)) await assertNotLastOwner(prisma, ctx, 'remove');
    if (isOrgAdminTier(membership.role)) await assertNotLastAdministrator(prisma, ctx, 'remove');

    // The fan-in and the delete commit together (#5373). The fan-in used to
    // commit on its own before a delete the last-owner trigger could still
    // refuse, leaving the member with the org role and no tenant access.
    let handedOver: ClientOwnershipHandover[] = [];
    let released: ReleasedAssignment[] = [];
    let withdrawn: WithdrawnInvite[] = [];
    let firmInvites: Awaited<ReturnType<typeof withdrawLeaverOrgInvitesInTx>> = [];
    let sentInvites: Awaited<ReturnType<typeof revokeSentOrgInvitesInTx>> = [];
    let held: ReadonlyMap<string, HeldStanding> = new Map();
    let stopped: StoppedAccess[] = [];
    const deprovision = await prisma.$transaction(async (tx) => {
        let fanIn: DeprovisionResult | undefined;
        const wasAdmin = isOrgAdminTier(membership.role);
        await lockMembershipAsRead(tx, ctx, userId, membership.role);
        // In an audit firm the remover may become a client's Owner below, so
        // their own leaving waits here too, whoever they are removing.
        if (wasAdmin || ctx.edition === 'AUDIT') await lockOrgAdministrators(tx, ctx.organizationId);
        if (wasAdmin) {
            if (isOrgOwner(membership.role)) await assertNotLastOwner(tx, ctx, 'remove');
            await assertNotLastAdministrator(tx, ctx, 'remove');
        }
        // Before any workspace row goes: what each membership held.
        held = await readOrgStandingInTx(tx, ctx.organizationId, userId);
        // A partner who opened clients leaves an audit firm without them
        // (Infleqt Audit 1H, decision 41): the remover takes each client the
        // leaver was the only Owner of, and the leaver's Owner rows go, in
        // this transaction. Before the rest: it takes the workspaces' owner
        // locks. Inflect Compliance behaves as before.
        if (ctx.edition === 'AUDIT') {
            handedOver = await handOverLeaverClientOwnership(tx, ctx.organizationId, userId, ctx.userId);
        }
        if (wasAdmin) {
            // Fan-in BEFORE deleting the OrgMembership, inside the same
            // transaction, so the user's tenant-side ADMIN rows go only
            // if the org-admin status goes too.
            fanIn = await deprovisionOrgAdmin(ctx.organizationId, userId, tx);
        }
        // Whoever leaves an audit firm leaves its clients with it (Infleqt
        // Audit 1b, 1H), and its invitations to them and to the firm itself:
        // in this transaction, so a refused removal takes nothing with it.
        if (ctx.edition === 'AUDIT') {
            released = await releaseLeaverClients(tx, ctx.organizationId, userId);
            withdrawn = await withdrawLeaverInvitesInTx(tx, ctx.organizationId, userId);
            firmInvites = await withdrawLeaverOrgInvitesInTx(tx, ctx.organizationId, userId);
        } else {
            released = await releaseFirmStaffAssignments(tx, ctx.organizationId, userId, ctx.edition);
        }
        // Whoever they invited to the organization, in both products: an
        // administrator's invitation opens every workspace to its holder.
        sentInvites = await revokeSentOrgInvitesInTx(tx, ctx.organizationId, userId);
        await tx.orgMembership.delete({
            where: { id: membership.id },
        });
        const ended = [...(fanIn?.tenantIds ?? []), ...[...released, ...handedOver].map((r) => r.tenantId)];
        // The keys and links they made end where no membership of theirs is left.
        stopped = await stopLeaverAccessInTx(tx, ctx, { tenantIds: ended, userIds: [userId] });
        await reportAuditorsAcrossInTx(tx, ctx.requestId, heldIn(held, ended));
        return fanIn;
    });

    await recordStoppedAccessAcross({ userId: ctx.userId, actorType: 'USER', requestId: ctx.requestId }, 'ORG_MEMBER_REMOVED', stopped);

    await emitFirmClientAccessEnded(ctx, {
        sourceAction: 'org_member_removed',
        targetUserId: userId,
        previousOrgRole: membership.role,
        released,
        handedOver,
        withdrawn,
        held,
    });

    if (deprovision && deprovision.tenantIds.length > 0) {
        await emitOrgMembershipAudit(ctx, {
            action: 'ORG_ADMIN_DEPROVISIONED',
            sourceAction: 'org_member_removed',
            targetUserId: userId,
            tenantIds: deprovision.tenantIds,
            previousOrgRole: membership.role,
            perTenant: perTenantOf(held, deprovision.tenantIds),
        });
    }

    // Epic B — durable org-scoped audit. The ORG_MEMBER_REMOVED row
    // is always written; the fan-in summary lands separately when
    // the deprovision actually deleted any auto-provisioned rows.
    await emitOrgAudit(ctx, {
        action: OrgAuditAction.ORG_MEMBER_REMOVED,
        targetUserId: userId,
        detailsJson: {
            previousRole: membership.role,
            deprovisionedTenantCount: deprovision?.deleted ?? 0,
            ...(handedOver.length > 0 ? { handedOverClientCount: handedOver.length } : {}),
        },
    });
    for (const invite of firmInvites) {
        await emitOrgAudit(ctx, {
            action: OrgAuditAction.ORG_INVITE_REVOKED,
            targetUserId: userId,
            // By id, never the address (#5950).
            detailsJson: { inviteId: invite.id, role: invite.role, trigger: 'org_member_removed' },
        });
    }
    await emitSentInvitesRevoked(ctx, userId, sentInvites, 'org_member_removed');
    if (deprovision && deprovision.deleted > 0) {
        await emitOrgAudit(ctx, {
            action: OrgAuditAction.ORG_ADMIN_DEPROVISIONED_FROM_TENANTS,
            targetUserId: userId,
            detailsJson: {
                trigger: 'org_member_removed',
                tenantCount: deprovision.deleted,
                tenantIds: deprovision.tenantIds,
                role: 'ADMIN',
            },
        });
    }

    logger.info('org-members.removed', {
        component: 'org-members',
        organizationId: ctx.organizationId,
        userId,
        wasOrgAdmin: isOrgAdminTier(membership.role),
        deprovisionedTenants: deprovision?.deleted ?? 0,
        requestId: ctx.requestId,
    });

    return {
        deletedMembershipId: membership.id,
        wasOrgAdmin: isOrgAdminTier(membership.role),
        deprovision,
        ...(handedOver.length > 0 ? { handedOver } : {}),
    };
}

// ── changeOrgMemberRole ───────────────────────────────────────────────

export interface ChangeOrgMemberRoleInput {
    userId: string;
    role: OrgRole;
}

export type ChangeOrgMemberRoleTransition =
    | 'noop'
    | 'reader_to_admin'
    | 'admin_to_reader'
    /** An owner becomes an admin: the role only, no tenant access moves (#4576). */
    | 'owner_to_admin'
    /** An admin becomes an owner: the role only; they already hold tenant ADMIN. */
    | 'admin_to_owner'
    /** A reader becomes an owner: fans ADMIN out to every tenant, as reader_to_admin does. */
    | 'reader_to_owner';

export interface ChangeOrgMemberRoleResult {
    membership: {
        id: string;
        organizationId: string;
        userId: string;
        role: OrgRole;
    };
    /** Which transition the change effected. `noop` means the row was
     *  already at the requested role — no provisioning side effects. */
    transition: ChangeOrgMemberRoleTransition;
    /** Provisioning fan-out result, populated only on `reader_to_admin`. */
    provision?: ProvisionResult;
    /** Deprovision fan-in result, populated only on `admin_to_reader`. */
    deprovision?: DeprovisionResult;
    /** Audit firm only, on `admin_to_reader`: the clients they owned, now owned by the caller or another Owner. */
    handedOver?: ClientOwnershipHandover[];
}

/**
 * Atomic role transition for an existing org member.
 *
 * Replaces the legacy remove-and-readd workaround. The OrgMembership
 * UPDATE and the matching tenant fan-out / fan-in commit together in
 * a single `$transaction`, so either:
 *
 *   - both sides succeed (the desired end state), or
 *   - both sides roll back (we stay in the prior state).
 *
 * Never half-state — no admin without tenant access, no orphaned
 * ADMIN memberships pointing at a now-READER user.
 *
 * Idempotent on no-op transitions (target role == current role).
 *
 * Last-admin guard: ADMIN→READER refuses if the target is the only
 * remaining ORG_ADMIN. Promote someone else first.
 */
export async function changeOrgMemberRole(
    ctx: OrgContext,
    input: ChangeOrgMemberRoleInput,
): Promise<ChangeOrgMemberRoleResult> {
    // The escalation path, and until now the route's inline check was the ONLY
    // authorization on it. A READER→ADMIN promotion fans Role.ADMIN membership
    // rows into every tenant in the org (org-provisioning.ts), and the success
    // is audited as ORG_MEMBER_ROLE_CHANGED — so the ledger recorded every
    // escalation that worked and nothing about one that was blocked.
    assertCanManageOrgMembers(ctx);
    const userId = input.userId?.trim();
    if (!userId) {
        throw new ValidationError('userId is required');
    }
    const newRole = input.role;
    if (newRole !== 'ORG_OWNER' && newRole !== 'ORG_ADMIN' && newRole !== 'ORG_READER') {
        throw new ValidationError(
            `Invalid role '${String(newRole)}' — must be ORG_OWNER, ORG_ADMIN or ORG_READER`,
        );
    }

    const existing = await prisma.orgMembership.findUnique({
        where: {
            organizationId_userId: {
                organizationId: ctx.organizationId,
                userId,
            },
        },
        select: { id: true, role: true },
    });
    if (!existing) {
        throw new NotFoundError('Org membership not found');
    }
    // An owner's membership is changed only by another owner, and only an
    // owner makes one (#4576).
    await assertMayChangeOwnerRow(ctx, existing.role, userId, 'change');
    await assertMayChangeOwnerRow(ctx, newRole, userId, 'change');

    // No-op fast path. Returns success without opening a transaction
    // or touching the provisioning chain — repeated PUT with the same
    // role is cheap and safe.
    if (existing.role === newRole) {
        logger.info('org-members.role_change_noop', {
            component: 'org-members',
            organizationId: ctx.organizationId,
            userId,
            role: newRole,
            requestId: ctx.requestId,
        });
        return {
            membership: {
                id: existing.id,
                organizationId: ctx.organizationId,
                userId,
                role: existing.role,
            },
            transition: 'noop',
        };
    }

    // Last-owner and last-admin guards, read outside the transaction for a
    // refusal that opens none. They are decided by the re-check under the
    // organization's lock inside it (#5373): without the lock two owners
    // demoting each other each counted the other as still an owner.
    if (isOrgOwner(existing.role)) await assertNotLastOwner(prisma, ctx, 'demote');
    if (isOrgAdminTier(existing.role) && newRole === 'ORG_READER') {
        await assertNotLastAdministrator(prisma, ctx, 'demote');
    }

    const transition = transitionOf(existing.role, newRole);

    let held: ReadonlyMap<string, HeldStanding> = new Map();
    let stopped: StoppedAccess[] = [];
    let handedOver: ClientOwnershipHandover[] = [];
    let released: ReleasedAssignment[] = [];
    let withdrawn: WithdrawnInvite[] = [];
    let sentInvites: Awaited<ReturnType<typeof revokeSentOrgInvitesInTx>> = [];
    const result = await prisma.$transaction(async (tx) => {
        await lockMembershipAsRead(tx, ctx, userId, existing.role);
        // Re-check the guards INSIDE the transaction, after taking the
        // organization's lock (#5373). The lock is what makes this tight:
        // READ COMMITTED alone let two concurrent demotions each count the
        // other's row as unchanged, and both commit.
        if (isOrgAdminTier(existing.role)) await lockOrgAdministrators(tx, ctx.organizationId);
        if (isOrgOwner(existing.role)) await assertNotLastOwner(tx, ctx, 'demote');
        if (isOrgAdminTier(existing.role) && newRole === 'ORG_READER') {
            await assertNotLastAdministrator(tx, ctx, 'demote');
        }
        // Before any workspace row goes: what each membership held.
        held = await readOrgStandingInTx(tx, ctx.organizationId, userId);

        const updated = await tx.orgMembership.update({
            where: { id: existing.id },
            data: { role: newRole },
            select: {
                id: true,
                organizationId: true,
                userId: true,
                role: true,
            },
        });

        let provision: ProvisionResult | undefined;
        let deprovision: DeprovisionResult | undefined;

        if (transition === 'reader_to_admin' || transition === 'reader_to_owner') {
            // A staff member of an audit firm promoted to its Admin gives up
            // their client assignments (Infleqt Audit 1b), so the fan-out
            // below gives ADMIN on every client, those included; without this
            // skipDuplicates would keep the assigned ones at Auditor.
            const replaced = await releaseFirmStaffAssignments(tx, ctx.organizationId, userId, ctx.edition);
            // Fan out ADMIN rows into every child tenant. Idempotent
            // — pre-existing manual memberships are preserved by the
            // unique-on-(tenantId, userId) skipDuplicates path.
            provision = await provisionOrgAdminToTenants(
                ctx.organizationId,
                userId,
                tx,
            );
            // A replaced assignment left them a member, so this stops nothing
            // unless the fan-out did not reach that client.
            stopped = await stopLeaverAccessInTx(tx, ctx, { tenantIds: replaced.map((r) => r.tenantId), userIds: [userId] });
            await reportAuditorsAcrossInTx(tx, ctx.requestId, heldIn(held, replaced.map((r) => r.tenantId)));
        } else if (transition === 'admin_to_reader') {
            // A partner or manager who becomes an audit firm's staff keeps no
            // client, exactly as on leaving it: staff reach a client only once
            // assigned. The caller takes each client they were the only Owner of.
            if (ctx.edition === 'AUDIT') {
                handedOver = await handOverLeaverClientOwnership(tx, ctx.organizationId, userId, ctx.userId);
            }
            // Fan in. `deprovisionOrgAdmin` deletes ONLY rows tagged
            // `provisionedByOrgId === ctx.organizationId` AND
            // `role === ADMIN`. Manually-granted tenant memberships
            // and rows from a different org survive.
            deprovision = await deprovisionOrgAdmin(
                ctx.organizationId,
                userId,
                tx,
            );
            // Then every other way onto a client, as on leaving.
            if (ctx.edition === 'AUDIT') {
                released = await releaseLeaverClients(tx, ctx.organizationId, userId);
                withdrawn = await withdrawLeaverInvitesInTx(tx, ctx.organizationId, userId);
            }
            // And the invitations they sent as its administrator, as on leaving.
            sentInvites = await revokeSentOrgInvitesInTx(tx, ctx.organizationId, userId);
            const ended = [...deprovision.tenantIds, ...[...released, ...handedOver].map((r) => r.tenantId)];
            stopped = await stopLeaverAccessInTx(tx, ctx, { tenantIds: ended, userIds: [userId] });
            await reportAuditorsAcrossInTx(tx, ctx.requestId, heldIn(held, ended));
        }

        return { updated, provision, deprovision };
    });

    // Audit fan-out — runs AFTER the transaction commits, mirroring
    // the post-commit semantics of `events/audit.ts:logEvent`. If the
    // transaction had rolled back we wouldn't reach this line.
    if (
        (transition === 'reader_to_admin' || transition === 'reader_to_owner') &&
        result.provision &&
        result.provision.tenantIds.length > 0
    ) {
        await emitOrgMembershipAudit(ctx, {
            action: 'ORG_ADMIN_PROVISIONED',
            sourceAction: 'org_member_promoted',
            targetUserId: userId,
            tenantIds: result.provision.tenantIds,
            previousOrgRole: 'ORG_READER',
            newOrgRole: newRole,
            // A staff assignment the fan-out replaced: what it held.
            perTenant: perTenantOf(held, result.provision.tenantIds),
        });
    } else if (
        transition === 'admin_to_reader' &&
        result.deprovision &&
        result.deprovision.tenantIds.length > 0
    ) {
        await emitOrgMembershipAudit(ctx, {
            action: 'ORG_ADMIN_DEPROVISIONED',
            sourceAction: 'org_member_demoted',
            targetUserId: userId,
            tenantIds: result.deprovision.tenantIds,
            previousOrgRole: existing.role,
            newOrgRole: 'ORG_READER',
            perTenant: perTenantOf(held, result.deprovision.tenantIds),
        });
    }

    await recordStoppedAccessAcross({ userId: ctx.userId, actorType: 'USER', requestId: ctx.requestId }, 'ORG_ROLE_CHANGED', stopped);

    await emitFirmClientAccessEnded(ctx, {
        sourceAction: 'org_member_demoted',
        targetUserId: userId,
        previousOrgRole: existing.role,
        newOrgRole: newRole,
        released,
        handedOver,
        withdrawn,
        held,
    });

    // Epic B — durable org-scoped audit. ORG_MEMBER_ROLE_CHANGED
    // records the role transition; the fan-out / fan-in summary lands
    // as a separate row when it actually moved tenant access.
    await emitOrgAudit(ctx, {
        action: OrgAuditAction.ORG_MEMBER_ROLE_CHANGED,
        targetUserId: userId,
        detailsJson: {
            previousRole: existing.role,
            newRole,
            transition,
            provisionedTenantCount: result.provision?.created ?? 0,
            deprovisionedTenantCount: result.deprovision?.deleted ?? 0,
            ...(handedOver.length > 0 ? { handedOverClientCount: handedOver.length } : {}),
        },
    });
    await emitSentInvitesRevoked(ctx, userId, sentInvites, 'org_member_demoted');
    if (
        (transition === 'reader_to_admin' || transition === 'reader_to_owner') &&
        result.provision &&
        result.provision.created > 0
    ) {
        await emitOrgAudit(ctx, {
            action: OrgAuditAction.ORG_ADMIN_PROVISIONED_TO_TENANTS,
            targetUserId: userId,
            detailsJson: {
                trigger: 'org_member_promoted',
                tenantCount: result.provision.created,
                tenantIds: result.provision.tenantIds,
                role: 'ADMIN',
            },
        });
    } else if (transition === 'admin_to_reader' && result.deprovision && result.deprovision.deleted > 0) {
        await emitOrgAudit(ctx, {
            action: OrgAuditAction.ORG_ADMIN_DEPROVISIONED_FROM_TENANTS,
            targetUserId: userId,
            detailsJson: {
                trigger: 'org_member_demoted',
                tenantCount: result.deprovision.deleted,
                tenantIds: result.deprovision.tenantIds,
                role: 'ADMIN',
            },
        });
    }

    logger.info('org-members.role_changed', {
        component: 'org-members',
        organizationId: ctx.organizationId,
        userId,
        previousRole: existing.role,
        newRole,
        transition,
        provisionedTenants: result.provision?.created ?? 0,
        deprovisionedTenants: result.deprovision?.deleted ?? 0,
        requestId: ctx.requestId,
    });

    return {
        membership: result.updated,
        transition,
        provision: result.provision,
        deprovision: result.deprovision,
        ...(handedOver.length > 0 ? { handedOver } : {}),
    };
}

// ── What stops with a membership ──────────────────────────────────────

/** What is about to be done to a member of the organization. */
export type OrgLeaverAct =
    | { readonly act: 'remove' | 'demote'; readonly userId: string }
    | { readonly act: 'unassign'; readonly userId: string; readonly tenantId: string };

/**
 * Organization page: before a member is removed, loses the organization's
 * administration, or is taken off a client. The memberships are read with the
 * where clauses those acts delete by, so this names what they will end.
 */
export async function previewOrgMemberLeaving(ctx: OrgContext, asked: OrgLeaverAct): Promise<LeaverAccessPreview> {
    if (!ctx.permissions.canManageMembers) {
        throw forbidden('You do not have permission to manage members of this organization');
    }
    const { organizationId, edition } = ctx;
    const { userId } = asked;
    return prisma.$transaction(async (tx) => {
        const member = await tx.orgMembership.findUnique({ where: { organizationId_userId: { organizationId, userId } }, select: { role: true } });
        if (!member) throw new NotFoundError('Org membership not found');
        const ending: Prisma.TenantMembershipWhereInput[] = [];
        if (asked.act === 'unassign') {
            ending.push({ ...staffAssignmentsWhere(organizationId, userId, edition), tenantId: asked.tenantId });
        } else {
            if (isOrgAdminTier(member.role)) ending.push(fanOutWhere(organizationId, userId));
            if (edition === 'AUDIT') ending.push(leaverClientsWhere(organizationId, userId));
            else if (asked.act === 'remove') ending.push(staffAssignmentsWhere(organizationId, userId, edition));
        }
        const leaving = await tx.tenantMembership.findMany({
            where: { OR: ending },
            select: { tenantId: true, userId: true, role: true, tenant: { select: { name: true } } },
        });
        // Each thing is said with its workspace. What it is called is said only
        // where the reader runs that workspace too; elsewhere it is counted.
        const runs = await tx.tenantMembership.findMany({
            where: { userId: ctx.userId, tenantId: { in: leaving.map((m) => m.tenantId) }, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] }, customRoleId: null },
            select: { tenantId: true },
        });
        const run = new Set(runs.map((m) => m.tenantId));
        const preview = await previewOf(tx, leaving, {
            mayName: (_kind, tenantId) => run.has(tenantId),
            workspaceNames: new Map(leaving.map((m) => [m.tenantId, m.tenant.name])),
        });
        const invitations = asked.act === 'unassign' ? 0 : await countSentOrgInvites(tx, organizationId, userId);
        return invitations === 0 ? preview : { ...preview, stops: [{ kind: 'ORG_INVITATION', count: invitations, items: [] }, ...preview.stops] };
    });
}

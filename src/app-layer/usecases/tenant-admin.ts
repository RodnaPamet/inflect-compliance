/**
 * Tenant Admin Usecases — Member Management & Settings
 *
 * Core admin functions for Epic 12: Admin UI & RBAC Management.
 * All mutations require ADMIN role, enforced server-side via policies.
 *
 * Safety invariants:
 *   - Cannot demote yourself (last-admin protection)
 *   - Cannot deactivate yourself
 *   - Cannot assign a role higher than ADMIN (only ADMIN exists above EDITOR)
 *   - Never leave the tenant without an ACTIVE OWNER. Every member change
 *     here takes the tenant's owner lock (`lockTenantOwners`, the key the
 *     `tenant_membership_last_owner_guard` trigger takes) FIRST in its
 *     transaction, so its last-OWNER and last-admin counts read the committed
 *     result of any concurrent change: without it two OWNERs demoting each
 *     other at once each counted the other and both committed (#5388).
 *
 * @module usecases/tenant-admin
 */
import { assertEditionAdmitsTenantRole } from '@/lib/edition/tenant-edition';
import { RequestContext } from '../types';
import {
    assertCanManageMembers,
    assertCanChangeRoles,
    assertCanViewAdminSettings,
    assertNotSelfDemotion,
    assertNotSelfDeactivation,
} from '../policies/admin.policies';
import { assertCanRead } from '../policies/common';
import { assertMayGrantBuiltInRole } from '../policies/role-grant.policies';
import { memberCanSignOffTasks, REVIEWER_ELIGIBILITY_SELECT } from './task-reviewer-eligibility';
import { mayAnswerEvidenceRequest } from './evidence-requestee-eligibility';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { logEvent } from '../events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound, badRequest, forbidden, ConflictError } from '@/lib/errors/types';
import { getPermissionsForRole } from '@/lib/permissions';
import { announceAccessChange } from '@/lib/modules/access-changes';
import { loadGuestInvites } from '@/lib/modules/guest-invites';
import { peopleWithoutSeatInTx } from '@/lib/server/module-grants.server';
import type { SeatModule } from '@/lib/server/module-seat-people';
import type { Role } from '@prisma/client';
import {
    BUILT_IN_SCOPE_REFUSAL,
    builtInScopeRoleMessage,
    isMemberRoleChangeRole,
    isOwnerManagedRole,
    mayCarryCustomRole,
    OWNER_MANAGED_MEMBERSHIP_END_REFUSAL,
    ownerManagedMembershipEndMessage,
    ownerManagedRoleMessage,
    unassignableRoleMessage,
} from '@/lib/roles';
import {
    assertCustomRoleAssignableInTx,
    assertCustomRoleCarriageInTx,
    logCustomRoleChange,
    writeCustomRoleInTx,
} from './custom-roles';
import { lockTenantOwners } from './tenant-owner-lock';
import { endConnectionsOfRemovedMemberInTx } from './user-calendar-connection';
import { runAfterMemberRemoved, runMemberRemovalHooks, type AfterRemovalWork } from './member-removal-hooks';
import { lockAuditorIndependence } from './auditor-independence';
import {
    clearStandingInTx,
    readStandingInTx,
    reportAuditorsOfEndedMembersInTx,
    standingClearedDetails,
} from './membership-standing';
import { recordStoppedAccess, stopLeaverAccessInTx } from './leaver-access';

// Safety cap on the two whole-tenant membership scans below. Both feed
// surfaces that legitimately want every member (the admin roster, and the
// people-picker options), so neither can paginate — the cap is a latency and
// memory guard against a pathological tenant, not a page size. Set an order
// of magnitude above the largest plausible tenant so it does not bind in
// practice; when it does bind, it truncates the OLDEST-first ordering
// deterministically rather than returning an arbitrary subset.
//
// Neither read was bounded before, and the Layer-D2 unbounded-findMany budget
// could not see them: D2 scans `src/app-layer/repositories`, and these live in
// usecases.
const MEMBERSHIP_SCAN_CAP = 5000;

// ─── List Members ───

export async function listTenantMembers(ctx: RequestContext) {
    assertCanViewAdminSettings(ctx);
    const memberships = await runInTenantContext(ctx, (db) =>
        db.tenantMembership.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: { in: ['ACTIVE', 'INVITED', 'DEACTIVATED'] },
            },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        image: true,
                        createdAt: true,
                    },
                },
                invitedBy: {
                    select: { id: true, name: true },
                },
                customRole: {
                    select: { id: true, name: true },
                },
                // Each role-layered module's row (decision 802), with the
                // version the members page sends back on a change.
                moduleRoles: {
                    select: { module: true, role: true, version: true },
                    take: 8,
                },
            },
            orderBy: { createdAt: 'asc' },
            take: MEMBERSHIP_SCAN_CAP,
        })
    );

    // Epic C.3 — attach live-session counts so the admin members UI
    // can surface "3 active sessions" without an N+1 cascade of
    // requests. Best-effort: a DB failure falls back to 0 counts and
    // the UI degrades gracefully rather than failing the whole page.
    let counts: Record<string, number> = {};
    try {
        const { countActiveSessionsForTenantUsers } = await import(
            '@/lib/security/session-tracker'
        );
        counts = await countActiveSessionsForTenantUsers(ctx.tenantId);
    } catch {
        counts = {};
    }
    // Where a guest of a project is one (module map, 8.4g): the module's rows, asked
    // through its hook, and only in a workspace that has guests.
    const guests = memberships.filter((m) => m.role === 'PROJECT_GUEST').map((m) => m.userId);
    const places = guests.length > 0 ? await (await loadGuestInvites()).places(ctx.tenantId, guests) : null;
    // Whose firm somebody is from (8.4h), a member's too: asked where the module is held.
    const firms = guests.length > 0 || ctx.heldModules?.includes('PM') ? await (await loadGuestInvites()).firms(ctx.tenantId, memberships.map((m) => m.userId)) : null;
    return memberships.map((m) => ({
        ...m,
        activeSessionCount: counts[m.userId] ?? 0,
        ...(m.role === 'PROJECT_GUEST' ? { guestProjects: places?.get(m.userId) ?? 0 } : {}),
        ...(firms?.has(m.userId) ? { firm: firms.get(m.userId) } : {}),
    }));
}

// ─── List Assignable Users (B1 — task-assignee population fix) ───
//
// `listTenantMembers` above is admin-gated — that's correct because
// the admin view exposes session counts, invite state, deactivated
// rows, and custom-role linkage. But the in-product
// "assign this task / risk / evidence to a teammate" pickers need a
// roster too, and non-admin users (EDITOR / READER) have a real
// reason to read it. Pre-B1 the only roster endpoint was the
// admin one, so the `<UserCombobox>` silently rendered an empty
// dropdown for everyone below ADMIN.
//
// This usecase returns the MINIMAL safe shape — id + name + email +
// image, ACTIVE rows only, no session counts, no role badges, no
// invite/deactivated rows. Read access via `assertCanRead`, which
// every signed-in tenant member has.

export interface AssignableUser {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
    /** Present, and true, on whoever has no seat in the module that was asked about (`seatsOf`). */
    withoutSeat?: true;
}

export async function listAssignableUsers(
    ctx: RequestContext,
    options: {
        /**
         * #4278 — only the members a task's reviewer may be: those whose
         * role can edit tasks, and so can sign one off. The same rule the
         * task write paths enforce (`memberCanSignOffTasks`), so the
         * reviewer picker offers exactly the people the write accepts.
         * The roster shape is unchanged — no role leaves the server.
         */
        taskReviewersOnly?: boolean;
        /**
         * Only the members an evidence request may be asked of: the same rule
         * the request write paths enforce (`mayAnswerEvidenceRequest`), so
         * the "Asked of" picker offers exactly the people a write accepts. In
         * an audit firm's client workspace that is the ACTIVE Clients alone
         * (Infleqt Audit 3d, owner decision 71).
         */
        evidenceRequesteesOnly?: boolean;
        /**
         * Mark everybody without a seat in this module, whom its writes refuse
         * (#6939). Whoever holds the module here is told, and nobody else.
         */
        seatsOf?: SeatModule;
    } = {},
): Promise<AssignableUser[]> {
    assertCanRead(ctx);
    // A guest of a project is there for its projects alone: no task, deal or account is theirs.
    const edition = options.evidenceRequesteesOnly ? await readTenantEdition({ tenantId: ctx.tenantId }) : null;
    const seatsOf = options.seatsOf && ctx.heldModules?.includes(options.seatsOf) ? options.seatsOf : null;
    const { memberships, withoutSeat } = await runInTenantContext(ctx, async (db) => {
        const rows = await db.tenantMembership.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: 'ACTIVE',
                role: { not: 'PROJECT_GUEST' },
            },
            select: {
                ...REVIEWER_ELIGIBILITY_SELECT,
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        image: true,
                    },
                },
            },
            orderBy: { createdAt: 'asc' },
            take: MEMBERSHIP_SCAN_CAP,
        });
        return {
            memberships: rows,
            withoutSeat: seatsOf
                ? await peopleWithoutSeatInTx(db, ctx.tenantId, seatsOf, rows.map((m) => m.user.id))
                : new Set<string>(),
        };
    });
    const eligible = options.taskReviewersOnly
        ? memberships.filter((m) => memberCanSignOffTasks(m))
        : edition
          ? memberships.filter((m) => mayAnswerEvidenceRequest(m, edition))
          : memberships;
    return eligible.map((m) => ({
        id: m.user.id,
        name: m.user.name,
        email: m.user.email,
        image: m.user.image,
        ...(withoutSeat.has(m.user.id) ? { withoutSeat: true as const } : {}),
    }));
}

// ─── Invite Member (DEPRECATED — use createInviteToken from tenant-invites.ts) ───
//
// This thin wrapper exists purely for backward-compatibility while callers
// are updated. The old "existing user → direct ACTIVE membership" path has
// been REMOVED — every membership must now go through redeemInvite.

export async function inviteTenantMember(
    ctx: RequestContext,
    input: { email: string; role: Role }
) {
    const { createInviteToken } = await import('./tenant-invites');
    const result = await createInviteToken(ctx, input);
    return { type: 'invited' as const, invite: result.invite, url: result.url };
}

// ─── Update Member Role ───

/** The membership row the role change and the custom-role change act on. */
type ActiveMembership = {
    id: string;
    userId: string;
    role: Role;
    customRoleId: string | null;
    user: { id: string; name: string | null; email: string };
};

/**
 * Change an EXISTING, ACTIVE member's built-in role — the members page.
 *
 * One of the two writers of `AI_ADMIN` (#3699 deploy 2; the other is an Entra
 * group mapping). It reads `MEMBER_ROLE_CHANGE_ROLES`, the writers' list plus
 * that role, and holds the role's two rules: moving a member INTO or OUT OF it
 * needs `admin.owner_management` (`OWNER_MANAGED_ROLES` — an ADMIN can neither
 * assign nor remove it), and a member carrying a custom role is not moved into
 * it (`mayCarryCustomRole` — refused, never cleared on the caller's behalf).
 *
 * The custom-role rule covers OWNER too since #3720: a member carrying a
 * custom role is not promoted to OWNER until it is removed (409,
 * `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`). An ADMIN never reaches that
 * check — promoting to OWNER is refused to them first.
 */
export async function updateTenantMemberRole(
    ctx: RequestContext,
    input: { membershipId: string; role: Role }
) {
    assertRoleChangeRequested(ctx, input.role);

    const changed = await runInTenantContext(ctx, async (db) => {
        // First, before the membership is read and the owners counted (#5388).
        await lockTenantOwners(db, ctx.tenantId);
        const membership = await findActiveMembership(db, ctx, input.membershipId);
        await assertRoleChangeAllowedInTx(db, ctx, membership, input.role);
        // The custom role the member keeps must be one the NEW role may carry
        // (owner decision, 2026-10-30): moving an ADMIN who carries one built
        // on ADMIN, or granting an admin-membership-only key, to another role
        // is refused until the custom role is changed. Here and not in
        // `assertRoleChangeAllowedInTx`, because the combined change below
        // judges the role and the custom role it is saved with together.
        await assertCustomRoleCarriageInTx(
            db,
            ctx.tenantId,
            { role: input.role, customRoleId: membership.customRoleId },
            membership,
            'change-role',
        );
        const updated = await db.tenantMembership.update({
            where: { id: input.membershipId },
            data: { role: input.role },
            include: { user: { select: { id: true, name: true, email: true } } },
        });
        await logRoleChange(db, ctx, membership, input.role, updated.id);
        return updated;
    });
    await announceAccessChange(ctx.tenantId, [changed.user.id]);
    return changed;
}

/**
 * The members page's Save when it changes BOTH the role and the custom role —
 * all or nothing (#4118).
 *
 * These were two requests' worth of work run one after the other, role first,
 * so a refused custom role (one the caller may not grant, or one deleted since
 * the page loaded) answered an error while the role change had already
 * committed. Now every check of both halves runs first, against the
 * membership as read — the custom-role half against the role it is about to
 * hold — then both writes, then both audit rows. A refusal of either half
 * writes nothing.
 *
 * Each half is the same code its single-field usecase runs
 * (`updateTenantMemberRole`, `assignCustomRole`), so the combination can
 * refuse nothing the two would allow one after the other, and allow nothing
 * either would refuse.
 */
export async function updateTenantMemberRoleAndCustomRole(
    ctx: RequestContext,
    input: { membershipId: string; role: Role; customRoleId: string | null }
) {
    assertRoleChangeRequested(ctx, input.role);
    assertCanManageMembers(ctx);

    const changed = await runInTenantContext(ctx, async (db) => {
        // First, before the membership is read and the owners counted (#5388).
        await lockTenantOwners(db, ctx.tenantId);
        const membership = await findActiveMembership(db, ctx, input.membershipId);
        await assertRoleChangeAllowedInTx(db, ctx, membership, input.role);
        await assertCustomRoleAssignableInTx(db, ctx, input.role, input.customRoleId, membership.customRoleId);
        // The pair as saved, against the pair as read: demoting an ADMIN while
        // replacing their ADMIN-built custom role passes, as it would with the
        // custom role changed first and the role second.
        await assertCustomRoleCarriageInTx(
            db,
            ctx.tenantId,
            { role: input.role, customRoleId: input.customRoleId },
            membership,
            input.customRoleId !== membership.customRoleId ? 'assign-custom-role' : 'change-role',
        );

        const roleChanged = await db.tenantMembership.update({
            where: { id: input.membershipId },
            data: { role: input.role },
            include: { user: { select: { id: true, name: true, email: true } } },
        });
        const updated = await writeCustomRoleInTx(db, input.membershipId, input.customRoleId);

        await logRoleChange(db, ctx, membership, input.role, roleChanged.id);
        await logCustomRoleChange(db, ctx, {
            membership: { ...membership, role: input.role },
            updated,
            customRoleId: input.customRoleId,
        });
        return updated;
    });
    await announceAccessChange(ctx.tenantId, [changed.user.id]);
    return changed;
}

/** The role change's checks that need no database: the caller and the role asked for. */
function assertRoleChangeRequested(ctx: RequestContext, role: Role): void {
    assertCanChangeRoles(ctx);

    // `MEMBER_ROLE_CHANGE_ROLES`, not `Role`: a new enum value is unassignable
    // here until it is added there on purpose.
    if (!isMemberRoleChangeRole(role)) {
        throw badRequest(unassignableRoleMessage(role));
    }
    // Into an OWNER-managed role — refused before the membership is even read.
    // OWNER keeps its own wording below; this is the AI_ADMIN half.
    const intoOwnerManaged = role !== 'OWNER' && isOwnerManagedRole(role);
    if (intoOwnerManaged && !ctx.appPermissions.admin.owner_management) {
        throw forbidden(ownerManagedRoleMessage(role));
    }
}

async function findActiveMembership(
    db: PrismaTx,
    ctx: RequestContext,
    membershipId: string,
): Promise<ActiveMembership> {
    const membership = await db.tenantMembership.findFirst({
        where: {
            id: membershipId,
            tenantId: ctx.tenantId,
            status: 'ACTIVE',
        },
        include: { user: { select: { id: true, name: true, email: true } } },
    });

    if (!membership) {
        throw notFound('Membership not found or not active.');
    }
    return membership;
}

/** Every refusal of a role change that reads the membership or the tenant. Writes nothing. */
/** The named reason an External auditor's role change is refused with (#6041). */
export const EXTERNAL_AUDITOR_ROLE_CHANGE_REFUSAL = 'EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE' as const;
/** The named reason a Client's role change is refused with (Infleqt Audit 2a). */
export const CLIENT_ROLE_CHANGE_REFUSAL = 'CLIENT_MEMBERSHIP_STAYS_CLIENT' as const;
const CLIENT_ROLE_CHANGE_MESSAGE =
    'A Client’s role is not changed on the members page: remove the membership to end their access.';
/** The named reason a project guest's role change is refused with (module map, 8.4f). */
export const PROJECT_GUEST_ROLE_CHANGE_REFUSAL = 'PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST' as const;
const EXTERNAL_AUDITOR_ROLE_CHANGE_MESSAGE =
    'An External auditor’s role is not changed on the members page: remove the membership to end their access.';

async function assertRoleChangeAllowedInTx(
    db: PrismaTx,
    ctx: RequestContext,
    membership: ActiveMembership,
    role: Role,
): Promise<void> {
    // Safety: prevent self-demotion
    assertNotSelfDemotion(ctx, membership.userId, role);

    // An External auditor's membership is never moved into a product role
    // (#6041): it is managed in its own pane (deploy 2), and its reach is its
    // own grant. The way in is never this page either — the role is not in
    // `MEMBER_ROLE_CHANGE_ROLES`, so `assertRoleChangeRequested` refused it.
    if (membership.role === 'EXTERNAL_AUDITOR') {
        throw new ConflictError(EXTERNAL_AUDITOR_ROLE_CHANGE_MESSAGE, {
            reason: EXTERNAL_AUDITOR_ROLE_CHANGE_REFUSAL,
        });
    }
    // A Client's membership is never moved into a firm role (Infleqt Audit
    // 2a): a person at the audited company is let in by the firm's invitation
    // (2c) and reaches only their own scope. Nor is it the way in: the role is
    // not in `MEMBER_ROLE_CHANGE_ROLES`.
    if (membership.role === 'CLIENT') {
        throw new ConflictError(CLIENT_ROLE_CHANGE_MESSAGE, { reason: CLIENT_ROLE_CHANGE_REFUSAL });
    }
    // Nor a project guest's (module map, 8.4f): a person of another company comes
    // in by a project's own invitation (8.4g), with a level in each project, which
    // no role of the workspace has.
    if (membership.role === 'PROJECT_GUEST') {
        throw new ConflictError('A project guest’s role is not changed on the members page: remove the membership to end their access.', {
            reason: PROJECT_GUEST_ROLE_CHANGE_REFUSAL,
        });
    }

    // An audit firm's workspace holds Partner, Manager and Auditor only
    // (Infleqt Audit 1c): Editor, Reader and AI admin are refused there.
    await assertEditionAdmitsTenantRole({ tenantId: ctx.tenantId }, role);

    // Safety: OWNER-boundary checks — only OWNERs can touch OWNER memberships
    // or promote to OWNER. The DB trigger is the backstop; these checks are
    // the user-friendly front door with clearer error messages.
    if (role === 'OWNER' && !ctx.appPermissions.admin.owner_management) {
        throw forbidden('Only OWNERs can promote to OWNER.');
    }
    if (membership.role === 'OWNER' && !ctx.appPermissions.admin.owner_management) {
        throw forbidden('Only OWNERs can modify an OWNER membership.');
    }
    // Out of an OWNER-managed role (AI_ADMIN).
    if (isOwnerManagedRole(membership.role) && !ctx.appPermissions.admin.owner_management) {
        throw forbidden(ownerManagedRoleMessage(membership.role));
    }
    // Nor may the new role add a permission the caller does not hold. Judged
    // on the built-in roles, whatever custom role sits over them now: the
    // built-in role is what the member falls back to when it goes.
    if (role !== membership.role) {
        assertMayGrantBuiltInRole(ctx, role, getPermissionsForRole(membership.role));
    }

    // A role whose scope is always the built-in one (OWNER, AI_ADMIN) never
    // sits under a custom role, which would replace it at resolution. This
    // also refuses a no-op OWNER → OWNER on a legacy row that carries one:
    // the database CHECK would refuse that write anyway, without a reason.
    if (membership.customRoleId && !mayCarryCustomRole(role)) {
        throw new ConflictError(builtInScopeRoleMessage(role, 'promote'), {
            reason: BUILT_IN_SCOPE_REFUSAL,
        });
    }

    // Safety: last-OWNER protection — do not demote the only OWNER.
    if (membership.role === 'OWNER' && role !== 'OWNER') {
        const ownerCount = await db.tenantMembership.count({
            where: {
                tenantId: ctx.tenantId,
                role: 'OWNER',
                status: 'ACTIVE',
            },
        });
        if (ownerCount <= 1) {
            throw forbidden('Cannot demote the last OWNER. Promote another OWNER first.');
        }
    }

    // Safety: last-admin protection (legacy — keep for non-OWNER admins)
    if (membership.role === 'ADMIN' && role !== 'ADMIN' && role !== 'OWNER') {
        await assertNotLastActiveAdmin(db, ctx, 'Cannot remove the last admin. Promote another member first.');
    }
}

async function logRoleChange(
    db: PrismaTx,
    ctx: RequestContext,
    membership: ActiveMembership,
    role: Role,
    entityId: string,
): Promise<void> {
    await logEvent(db, ctx, {
        action: 'MEMBER_ROLE_CHANGED',
        entityType: 'TenantMembership',
        entityId,
        // The member by id only (#5950, owner decision 2026-11-25): an audit
        // row outlives an erasure and `detailsJson` streams to the tenant's
        // SIEM, so it names nobody by address or name. A reader resolves
        // `targetUserId` while the person exists.
        details: `Role changed: ${membership.role} → ${role}`,
        detailsJson: {
            category: 'status_change',
            entityName: 'TenantMembership',
            fromStatus: membership.role,
            toStatus: role,
            targetUserId: membership.userId,
        },
    });
}

/**
 * Last-admin protection (legacy — kept for non-OWNER admins): refuse a change
 * that would leave the tenant with no ACTIVE ADMIN. The role change, the
 * deactivation and the removal each ask it, with their own sentence, for a
 * target that is an ACTIVE ADMIN.
 */
async function assertNotLastActiveAdmin(
    db: PrismaTx,
    ctx: RequestContext,
    refusal: string,
): Promise<void> {
    const adminCount = await db.tenantMembership.count({
        where: {
            tenantId: ctx.tenantId,
            role: 'ADMIN',
            status: 'ACTIVE',
        },
    });
    if (adminCount <= 1) {
        throw forbidden(refusal);
    }
}

/**
 * Only an OWNER (a holder of `admin.owner_management`) ends an OWNER-managed
 * membership — OWNER or AI_ADMIN (`OWNER_MANAGED_ROLES`), ACTIVE or
 * DEACTIVATED — the boundary the role change holds. Without it an ADMIN, who
 * cannot so much as change such a member's role, could switch the membership
 * off or delete it. AI_ADMIN joined the rule in #4118 (owner decision).
 */
function assertMayEndMembership(
    ctx: RequestContext,
    membership: { role: Role },
    verb: 'deactivate' | 'remove',
): void {
    if (isOwnerManagedRole(membership.role) && !ctx.appPermissions.admin.owner_management) {
        throw forbidden(ownerManagedMembershipEndMessage(membership.role, verb), {
            reason: OWNER_MANAGED_MEMBERSHIP_END_REFUSAL,
        });
    }
}

// ─── Deactivate Member ───

export async function deactivateTenantMember(
    ctx: RequestContext,
    input: { membershipId: string }
) {
    assertCanManageMembers(ctx);

    const deactivated = await runInTenantContext(ctx, async (db) => {
        // First, before the owner lock: the member may own an auditor agent.
        await lockAuditorIndependence(db, ctx);
        // Then before the membership is read and the owners counted (#5388).
        await lockTenantOwners(db, ctx.tenantId);
        const membership = await findActiveMembership(db, ctx, input.membershipId);

        // Safety: prevent self-deactivation
        assertNotSelfDeactivation(ctx, membership.userId);

        // Safety: only an OWNER deactivates an OWNER or an AI_ADMIN.
        assertMayEndMembership(ctx, membership, 'deactivate');

        // Safety: last-OWNER protection — cannot deactivate the only OWNER.
        if (membership.role === 'OWNER') {
            const ownerCount = await db.tenantMembership.count({
                where: {
                    tenantId: ctx.tenantId,
                    role: 'OWNER',
                    status: 'ACTIVE',
                },
            });
            if (ownerCount <= 1) {
                throw forbidden('Cannot deactivate the last OWNER.');
            }
        }

        // Safety: last-admin protection (legacy — keep for non-OWNER admins)
        if (membership.role === 'ADMIN') {
            await assertNotLastActiveAdmin(db, ctx, 'Cannot deactivate the last admin.');
        }

        const deactivated = await db.tenantMembership.update({
            where: { id: input.membershipId },
            data: {
                status: 'DEACTIVATED',
                deactivatedAt: new Date(),
            },
            include: { user: { select: { id: true, name: true, email: true } } },
        });
        // What was given to this membership ends with it, and the row says so.
        const cleared = await clearStandingInTx(db, { tenantId: ctx.tenantId, userId: membership.userId });
        // So do the keys and links they made.
        const stopped = await stopLeaverAccessInTx(db, ctx, { tenantIds: [ctx.tenantId], userIds: [membership.userId] });

        await logEvent(db, ctx, {
            action: 'MEMBER_DEACTIVATED',
            entityType: 'TenantMembership',
            entityId: deactivated.id,
            // By id only (#5950): `targetUserId` below names the person.
            details: 'Deactivated member',
            detailsJson: {
                category: 'status_change',
                entityName: 'TenantMembership',
                fromStatus: 'ACTIVE',
                toStatus: 'DEACTIVATED',
                // The person, by id (#5940, owner decision 2026-11-25): a DSAR
                // erasure finds this workspace from this row
                // (`readErasureWorkspaces`, TARGET_RECORD). `entityId` is the
                // membership, which no longer names anybody once it is gone.
                targetUserId: membership.userId,
                ...standingClearedDetails(cleared[0]),
            },
        });
        await recordStoppedAccess(db, ctx, 'MEMBER_DEACTIVATED', stopped);
        await reportAuditorsOfEndedMembersInTx(db, ctx, cleared);

        return deactivated;
    });
    await announceAccessChange(ctx.tenantId, [deactivated.user.id]);
    return deactivated;
}

/**
 * Hard-remove a member from the tenant (deletes the TenantMembership row).
 * Distinct from deactivate (soft, revocable): this fully detaches the user.
 * Works on ACTIVE or already-DEACTIVATED members. Same guardrails as
 * deactivate — no self-removal, an OWNER or an AI_ADMIN only by an OWNER, no
 * removing the last ACTIVE OWNER (the `tenant_membership_last_owner_guard` DB
 * trigger is the fail-closed backstop) and no removing the last ACTIVE ADMIN
 * (#4118 — deactivation refused it while removal allowed it).
 */
export async function removeTenantMember(
    ctx: RequestContext,
    input: { membershipId: string }
) {
    assertCanManageMembers(ctx);

    const { removed, left } = await runInTenantContext(ctx, async (db) => {
        // First, before the owner lock: the member may own an auditor agent.
        await lockAuditorIndependence(db, ctx);
        // Then before the membership is read and the owners counted (#5388).
        await lockTenantOwners(db, ctx.tenantId);
        const membership = await db.tenantMembership.findFirst({
            where: {
                id: input.membershipId,
                tenantId: ctx.tenantId,
            },
            include: { user: { select: { id: true, name: true, email: true } } },
        });

        if (!membership) {
            throw notFound('Membership not found.');
        }

        // Safety: prevent self-removal.
        if (ctx.userId === membership.userId) {
            throw forbidden('Cannot remove your own membership. Ask another admin.');
        }

        // Safety: only an OWNER removes an OWNER or an AI_ADMIN, ACTIVE or
        // DEACTIVATED — the same boundary as deactivation and the role change.
        assertMayEndMembership(ctx, membership, 'remove');

        // Safety: last-OWNER protection — cannot remove the only ACTIVE OWNER.
        if (membership.role === 'OWNER' && membership.status === 'ACTIVE') {
            const ownerCount = await db.tenantMembership.count({
                where: {
                    tenantId: ctx.tenantId,
                    role: 'OWNER',
                    status: 'ACTIVE',
                },
            });
            if (ownerCount <= 1) {
                throw forbidden('Cannot remove the last OWNER. Promote another OWNER first.');
            }
        }

        // Safety: last-admin protection — the check the role change and the
        // deactivation ask. A DEACTIVATED admin is not counted, so removing one
        // leaves the count as it was.
        if (membership.role === 'ADMIN' && membership.status === 'ACTIVE') {
            await assertNotLastActiveAdmin(db, ctx, 'Cannot remove the last admin. Promote another member first.');
        }

        const left = await deleteMembershipInTx(db, ctx, membership);

        return { removed: { id: membership.id, userId: membership.userId }, left };
    });
    await tellMembershipDeleted(ctx, removed, left);
    return removed;
}

/**
 * End the membership of a project's guest, because they are in no project any more
 * (module map, 8.4g; through `usecases/module-guests.ts`).
 *
 * The one act on a membership that does not ask `admin.members`: whoever may let a guest
 * into a project may also end the last of it. So it ends a guest's membership and no
 * other, and `stillEnds`, which the module's use case hands in, is asked inside the
 * transaction, before anything is written: it throws where they are in another project
 * now, and what it answers comes back. `ended` writes the module's own audit entry beside
 * this one's. All of the rest is what removing them on the Members page does.
 */
export async function endGuestMembership<T>(
    ctx: RequestContext,
    userId: string,
    module: { stillEnds(db: PrismaTx): Promise<T>; ended(db: PrismaTx, answer: T): Promise<void> },
): Promise<T> {
    if (!ctx.appPermissions.pm_projects.manage_members) {
        throw forbidden('You may not end the access of a guest.');
    }
    const { removed, left, answer } = await runInTenantContext(ctx, async (db) => {
        const answer = await module.stillEnds(db);
        const membership = await db.tenantMembership.findFirst({ where: { tenantId: ctx.tenantId, userId, role: { equals: 'PROJECT_GUEST' } }, select: { id: true, userId: true } });
        if (!membership) throw notFound('Membership not found.');
        const left = await deleteMembershipInTx(db, ctx, membership);
        await module.ended(db, answer);
        return { removed: membership, left, answer };
    });
    await tellMembershipDeleted(ctx, removed, left);
    return answer;
}

/** Delete a membership whose end has been decided: what the modules hold of the person first, then the row, and the audit entry that says what went with it. */
async function deleteMembershipInTx(db: PrismaTx, ctx: RequestContext, membership: { id: string; userId: string }): Promise<AfterRemovalWork[]> {
    // Each module's rows naming the person are cleared, around the
    // membership's row lock, before the delete (P8; `member-removal-hooks.ts`).
    const left = await runMemberRemovalHooks(db, ctx, {
        tenantId: ctx.tenantId,
        userId: membership.userId,
        membershipId: membership.id,
    });

    // Their calendar connection ends with it: the events Inflect pushed are taken
    // out of their calendar by the nightly run, and then the token is destroyed.
    // After the modules, whose feeds on it say first that theirs are to go.
    await endConnectionsOfRemovedMemberInTx(db, { tenantId: ctx.tenantId, userId: membership.userId }, new Date());

    // Deleting the row takes what was given to it; the audit row says what.
    const ended = await readStandingInTx(db, { tenantId: ctx.tenantId, userId: membership.userId });

    await db.tenantMembership.delete({
        where: { id: membership.id },
    });
    // The keys and links they made end with it.
    const stopped = await stopLeaverAccessInTx(db, ctx, { tenantIds: [ctx.tenantId], userIds: [membership.userId] });

    await logEvent(db, ctx, {
        action: 'MEMBER_REMOVED',
        entityType: 'TenantMembership',
        entityId: membership.id,
        // By id only (#5950): `targetUserId` below names the person.
        details: 'Removed member',
        // `logEvent` validates detailsJson.category against the 6-value
        // AuditDetailsJsonSchema enum — a hard delete is `entity_lifecycle`
        // + operation:'delete' (NOT the 'membership' category, which is
        // only accepted by the lower-level appendAuditEntry path).
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantMembership',
            operation: 'delete',
            event: 'member_removed',
            // The person, by id (#5940): the membership row this names is
            // deleted, so without it nothing ties the removal to them.
            targetUserId: membership.userId,
            ...standingClearedDetails(ended[0]),
        },
    });
    await recordStoppedAccess(db, ctx, 'MEMBER_REMOVED', stopped);
    await reportAuditorsOfEndedMembersInTx(db, ctx, ended);
    return left;
}

/** After the commit of such an end. */
async function tellMembershipDeleted(ctx: RequestContext, removed: { id: string; userId: string }, left: AfterRemovalWork[]): Promise<void> {
    await announceAccessChange(ctx.tenantId, [removed.userId]);
    await runAfterMemberRemoved(ctx, { tenantId: ctx.tenantId, userId: removed.userId, membershipId: removed.id }, left);
}

// ─── Tenant Admin Settings ───

export async function getTenantAdminSettings(ctx: RequestContext) {
    assertCanViewAdminSettings(ctx);

    return runInTenantContext(ctx, async (db) => {
        const [tenant, memberCounts, pendingInvites, identityProviders, securitySettings] =
            await Promise.all([
                db.tenant.findUnique({
                    where: { id: ctx.tenantId },
                    select: {
                        id: true,
                        name: true,
                        slug: true,
                        industry: true,
                        createdAt: true,
                    },
                }),
                db.tenantMembership.groupBy({
                    by: ['status'],
                    where: { tenantId: ctx.tenantId },
                    _count: { id: true },
                }),
                db.tenantInvite.count({
                    where: {
                        tenantId: ctx.tenantId,
                        acceptedAt: null,
                        revokedAt: null,
                        expiresAt: { gt: new Date() },
                    },
                }),
                db.tenantIdentityProvider.findMany({
                    where: { tenantId: ctx.tenantId },
                    select: {
                        id: true,
                        name: true,
                        type: true,
                        isEnabled: true,
                        isEnforced: true,
                    },
                }),
                db.tenantSecuritySettings.findUnique({
                    where: { tenantId: ctx.tenantId },
                    select: {
                        mfaPolicy: true,
                        sessionMaxAgeMinutes: true,
                    },
                }),
            ]);

        const statusCounts: Record<string, number> = {};
        for (const g of memberCounts) {
            statusCounts[g.status] = g._count.id;
        }

        return {
            tenant,
            members: {
                active: statusCounts['ACTIVE'] ?? 0,
                invited: statusCounts['INVITED'] ?? 0,
                deactivated: statusCounts['DEACTIVATED'] ?? 0,
                total: Object.values(statusCounts).reduce((a, b) => a + b, 0),
            },
            pendingInvites,
            identityProviders,
            security: securitySettings ?? { mfaPolicy: 'DISABLED', sessionMaxAgeMinutes: null },
        };
    });
}

// ─── List Pending Invites (DEPRECATED — use listPendingInvites from tenant-invites.ts) ───

export async function listPendingInvites(ctx: RequestContext) {
    const { listPendingInvites: listInvites } = await import('./tenant-invites');
    return listInvites(ctx);
}

// ─── Revoke Invite (DEPRECATED — use revokeInvite from tenant-invites.ts) ───

export async function revokeInvite(ctx: RequestContext, inviteId: string) {
    const { revokeInvite: revoke } = await import('./tenant-invites');
    return revoke(ctx, { inviteId });
}

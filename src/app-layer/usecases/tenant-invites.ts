/**
 * Tenant Invite Usecases — Token-Redemption Path to Membership
 *
 * Epic 1, PR 3. Every new TenantMembership row now comes through
 * redeemInvite — email-bound, time-limited, atomically consumed, and
 * audit-chained. The old "existing user → direct ACTIVE membership"
 * shortcut in tenant-admin.ts is gone.
 *
 * Canonical invite lifecycle:
 *   1. ADMIN calls createInviteToken → TenantInvite row + url.
 *   2. System emails the url to the invitee.
 *   3. Invitee loads /invite/[token] → previewInviteByToken (no side effect).
 *   4. Invitee signs in → redeemInvite is called → membership created.
 *   5. Admin may call revokeInvite at any time before step 4.
 *
 * @module usecases/tenant-invites
 */
import { coerceEdition, type ProductEdition } from '@/lib/edition/edition';
import { editionAdmitsTenantRole } from '@/lib/edition/roles';
import { assertEditionAdmitsTenantRole, readTenantEdition, readTenantEditions } from '@/lib/edition/tenant-edition';
import { isClientLevel, type ClientLevel } from '@/lib/client/scope-rules';
import type { Prisma, Role } from '@prisma/client';
import { RequestContext } from '../types';
import {
    assertCanManageMembers,
    assertCanViewAdminSettings,
} from '../policies/admin.policies';
import { assertMayGrantBuiltInRole } from '../policies/role-grant.policies';
import { logEvent } from '../events/audit';
import { appendAuditEntry } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { notFound, badRequest, forbidden, gone, internal, ConflictError } from '@/lib/errors/types';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { hashInviteToken, mintInviteToken } from '@/lib/auth/invite-token';
import { assertRedeemerExists } from '@/lib/auth/invite-redeemer';
import { belongingToAnotherCustomer } from '@/lib/auth/membership-agreement';
import { SCIM_ASSIGNABLE_ROLES, type ScimAssignableRole } from '@/lib/scim/roles';
import { isTenantSystemUserId } from '@/lib/tenant-system-user';
import {
    BUILT_IN_SCOPE_REFUSAL,
    CONFINED_ROLES,
    builtInScopeRoleMessage,
    customRoleCarriageRefusal,
    isAssignableTenantRole,
    isConfinedRole,
    isOwnerManagedRole,
    mayCarryCustomRole,
    unassignableRoleMessage,
} from '@/lib/roles';
import type { PrismaTx } from '@/lib/db-context';
import { ensureTenantSystemUser } from '../context-system';
import { assertCustomRoleCarriageInTx, assertMayRestoreCustomRoleInTx } from './custom-roles';
import { recordInviteSent, recordInviteRedeemed } from '@/lib/observability/business-metrics';
import type { InviteRefusal } from '@/lib/invite-refusals';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { NOTHING_OPENED, loadGuestInvites, type GuestSettled } from '@/lib/modules/guest-invites';
import {
    claimInviteSeatsInTx,
    planInviteSeats,
    releaseInviteReservationsInTx,
    releaseReservationsOfInvitesInTx,
    reserveInviteSeatsInTx,
} from './module-seats';
import { lockActiveMaker } from './active-maker';
import type { LeaverAccessSource, LeaverScope } from './leaver-access-types';
import { clearStandingInTx, standingClearedDetails } from './membership-standing';

// ─── Constants ──────────────────────────────────────────────────────

/**
 * Invite token time-to-live.
 *
 * TODO(future): make configurable via TenantSecuritySettings.inviteMaxAgeDays
 * once that column lands — the current schema has no such column.
 * For now 7 days is a safe default: short enough to limit exposure
 * from a leaked link, long enough for a recipient who checks email weekly.
 */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ─── What a caller is given ─────────────────────────────────────────

/**
 * Every field of an invitation but its token's hash. A write and a listing
 * select this, so nothing the link could be made from or matched against
 * leaves the usecase in a row.
 */
const INVITE_SELECT = {
    id: true,
    tenantId: true,
    email: true,
    role: true,
    clientLevel: true,
    invitedById: true,
    expiresAt: true,
    acceptedAt: true,
    revokedAt: true,
    createdAt: true,
    updatedAt: true,
} as const satisfies Prisma.TenantInviteSelect;

export type InviteRecord = Prisma.TenantInviteGetPayload<{ select: typeof INVITE_SELECT }>;

export interface CreateInviteResult {
    invite: InviteRecord;
    /**
     * The invitation's link, relative. It is given here once: the database
     * keeps only the token's hash, so showing or sending the link again means
     * inviting the address again, which makes a new one.
     */
    url: string;
}

// ─── createInviteToken ───────────────────────────────────────────────

/**
 * Mint a new TenantInvite row and return the invite + a relative URL.
 *
 * Security invariants:
 *   - Requires admin.members permission (assertCanManageMembers).
 *   - OWNER invites additionally require ctx.appPermissions.admin.owner_management.
 *   - Rejects a role holding a permission the sender does not (403,
 *     `CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER`), and the re-invitation of somebody
 *     whose inactive membership carries a custom role the sender could not
 *     assign, because redeeming puts both in force.
 *   - Rejects if the email already has an ACTIVE membership.
 *   - Rejects an OWNER invite (409, `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`)
 *     when the email's existing, inactive membership carries a custom role:
 *     redeeming would reactivate it as an OWNER with the custom role kept, and
 *     an OWNER never carries one (#3720). Refused here, before anything is
 *     sent, so the invitee is never handed an invite that cannot redeem.
 *   - Rejects an invite (409, `CUSTOM_ROLE_ADMIN_BASE_NEEDS_ADMIN_MEMBERSHIP` /
 *     `CUSTOM_ROLE_ADMIN_KEYS_NEED_ADMIN_MEMBERSHIP`) whose role could not
 *     carry the custom role that existing membership carries, when its old
 *     role could: redeeming would reactivate it in breach of the rule only an
 *     ADMIN membership may carry such a custom role (owner decision,
 *     2026-10-30).
 *   - Upserts on (tenantId, email) unique key, refreshing token + expiry.
 *   - `seatModules` (P12.1c, owner decision 2026-12-19: a named seat per
 *     person per module) reserves one seat of each module named for the
 *     invitee, in the invitation's transaction, until it expires: 409
 *     `MODULE_SEATS_EXHAUSTED` when a module's seats are all taken, 409
 *     `MODULE_SEAT_NOT_OFFERED` when the module is not sold by the seat or
 *     not held in full here. A new invitation to the same address releases
 *     the reservations of the one it replaces first.
 *
 * @returns invite row + relative URL (caller prepends origin for email).
 */
export async function createInviteToken(
    ctx: RequestContext,
    input: { email: string; role: Role; seatModules?: readonly GrantedModuleId[] },
): Promise<CreateInviteResult> {
    assertCanManageMembers(ctx);

    // An invite is a deferred membership write, so it takes the writers' list:
    // nobody is invited straight into AI_ADMIN (#3699). An OWNER promotes an
    // existing member on the members page instead.
    if (!isAssignableTenantRole(input.role)) {
        throw badRequest(unassignableRoleMessage(input.role));
    }

    if (input.role === 'OWNER') {
        if (!ctx.appPermissions.admin.owner_management) {
            throw forbidden('Only OWNERs can invite other OWNERs');
        }
    }
    // Nor a role that holds a permission the sender does not.
    assertMayGrantBuiltInRole(ctx, input.role);

    // Partner, Manager and Auditor only in an audit firm's workspace (1c).
    await assertEditionAdmitsTenantRole({ tenantId: ctx.tenantId }, input.role);

    const normalizedEmail = input.email.toLowerCase().trim();
    const { token, tokenHash } = mintInviteToken();
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    // The seats asked for are checked before the transaction (whether each
    // module is sold by the seat and held in full here); they are counted
    // and reserved inside it, under the organization's seat lock.
    const seatPlan = input.seatModules?.length
        ? await planInviteSeats(await readInviteSeatTenant(ctx.tenantId), input.seatModules)
        : null;

    const invite = await runInTenantContext(ctx, async (db) => {
        // The invitation ends with its sender's membership (`usecases/leaver-access.ts`).
        await lockActiveMaker(db, ctx);
        // Guard: reject if there's already an ACTIVE membership for this email.
        const existingUser = await db.user.findUnique({
            where: { emailHash: hashForLookup(normalizedEmail) },
            select: { id: true },
        });
        if (existingUser) {
            const existing = await db.tenantMembership.findUnique({
                where: {
                    tenantId_userId: {
                        tenantId: ctx.tenantId,
                        userId: existingUser.id,
                    },
                },
                select: { status: true, role: true, customRoleId: true },
            });
            if (existing?.status === 'ACTIVE') {
                throw badRequest('User is already a member of this tenant');
            }
            // A Client's membership is never moved into a firm role (2a), and
            // an invitation is a deferred move (Infleqt Audit 2c).
            refuseClientMembershipMove(existing?.role);
            refuseGuestMembershipMove(existing?.role);
            if (existing?.customRoleId && !mayCarryCustomRole(input.role)) {
                throw new ConflictError(builtInScopeRoleMessage(input.role, 'invite'), {
                    reason: BUILT_IN_SCOPE_REFUSAL,
                });
            }
            if (existing?.customRoleId) {
                await assertCustomRoleCarriageInTx(
                    db,
                    ctx.tenantId,
                    { role: input.role, customRoleId: existing.customRoleId },
                    { role: existing.role, customRoleId: existing.customRoleId },
                    'invite',
                );
                // Redeeming puts that custom role back in force with the role.
                await assertMayRestoreCustomRoleInTx(db, ctx, existing.customRoleId);
            }
        }

        // An External auditor's invitation is managed in its own pane, with
        // its grant (#6044): a member invite never replaces a live one.
        const prior = await db.tenantInvite.findUnique({
            where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
            select: { id: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true },
        });
        if (prior && prior.role === EXTERNAL_AUDITOR && isPendingInvite(prior, new Date())) {
            throw new ConflictError(
                'A pending External auditor invitation exists for this address. Revoke it on the External auditors page first.',
                { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
            );
        }
        refusePendingClientInvite(prior, new Date());
        refusePendingGuestInvite(prior, new Date());
        if (prior) {
            // A grant left on a revoked or expired External auditor invitation
            // must never ride along with the row this invite reuses.
            await db.externalAuditorGrant.deleteMany({ where: { tenantId: ctx.tenantId, inviteId: prior.id } });
            // Nor a seat the invitation it replaces still reserves (P12.1c).
            await releaseInviteReservationsInTx(db, prior.id, 'INVITE_REPLACED');
        }

        // Upsert — the @@unique([tenantId, email]) index handles dedup.
        const inv = await db.tenantInvite.upsert({
            where: {
                tenantId_email: {
                    tenantId: ctx.tenantId,
                    email: normalizedEmail,
                },
            },
            create: {
                tenantId: ctx.tenantId,
                email: normalizedEmail,
                role: input.role,
                tokenHash,
                invitedById: ctx.userId,
                expiresAt,
            },
            update: {
                role: input.role,
                // A reused row of a closed Client invitation keeps no level
                // (CHECK "TenantInvite_client_level_iff_client").
                clientLevel: null,
                tokenHash,
                invitedById: ctx.userId,
                expiresAt,
                revokedAt: null,
                acceptedAt: null,
            },
            select: INVITE_SELECT,
        });

        const seatModules = seatPlan ? await reserveInviteSeatsInTx(db, seatPlan, inv) : [];

        await logEvent(db, ctx, {
            action: 'MEMBER_INVITED',
            entityType: 'TenantInvite',
            entityId: inv.id,
            // No address (#5950, owner decision 2026-11-25). The invitee has
            // no account yet, so there is no user id to name: the row names the
            // INVITE (`entityId`), and a reader resolves it to the address
            // while the invite exists. An audit row outlives an erasure and
            // `detailsJson` streams to the tenant's SIEM.
            details: `Invited as ${input.role}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantInvite',
                operation: 'created',
                after: {
                    inviteId: inv.id,
                    role: input.role,
                    expiresAt: expiresAt.toISOString(),
                    ...(seatModules.length > 0 ? { seatModules } : {}),
                },
                summary: `Invited as ${input.role}`,
            },
        });

        return inv;
    });

    recordInviteSent();
    return { invite, url: `/invite/${token}` };
}

/** The inviting workspace's facts a seat plan needs. */
async function readInviteSeatTenant(tenantId: string): Promise<{ id: string; slug: string; organizationId: string | null }> {
    const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, slug: true, organizationId: true },
    });
    if (!tenant) throw notFound('Workspace not found');
    return tenant;
}

// ─── Client invitations (Infleqt Audit 2c, #6233) ─────────────────────

/** The role value a Client's invitation carries. */
const CLIENT = 'CLIENT' as const satisfies Role;

/** A Client's membership is never moved into another role, by any invitation (2a, 2c). */
export const CLIENT_MEMBERSHIP_STAYS_CLIENT = 'CLIENT_MEMBERSHIP_STAYS_CLIENT' as const;
/** A Client invitation for somebody whose membership here is in another role (owner decision 51). */
export const CLIENT_INVITE_OTHER_ROLE = 'CLIENT_INVITE_OTHER_ROLE' as const;
/** Redemption: the person is already an ACTIVE member of the workspace. */
export const CLIENT_INVITE_ACTIVE_MEMBER = 'CLIENT_INVITE_ACTIVE_MEMBER' as const;
/** Redemption: the workspace has left the audit edition since the invitation. */
export const CLIENT_INVITE_NOT_IN_EDITION = 'CLIENT_INVITE_NOT_IN_EDITION' as const;

function refuseClientMembershipMove(existingRole: Role | null | undefined): void {
    if (existingRole === CLIENT) {
        throw new ConflictError(
            'This person’s membership here is a client’s. Remove it on the Members page first.',
            { reason: CLIENT_MEMBERSHIP_STAYS_CLIENT },
        );
    }
}

/** A project guest's membership is never moved into another role by an invitation of the workspace (module map, 8.4f). */
export const PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST = 'PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST' as const;

function refuseGuestMembershipMove(existingRole: Role | null | undefined): void {
    if (existingRole === 'PROJECT_GUEST') {
        throw new ConflictError(
            'This person’s membership here is a project guest’s. Remove it on the Members page first.',
            { reason: PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST },
        );
    }
}

/** The refusal of an invitation of the workspace beside a guest's that still waits: it would take its projects from it (module map, 8.4g). */
function refusePendingGuestInvite(
    prior: { role: Role; acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date } | null,
    now: Date,
): void {
    if (prior && prior.role === PROJECT_GUEST && isPendingInvite(prior, now)) {
        throw new ConflictError(
            'A pending invitation for this address is for a guest of a project. Revoke it on the Members page first.',
            { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        );
    }
}

function refusePendingClientInvite(
    prior: { role: Role; acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date } | null,
    now: Date,
): void {
    if (prior && prior.role === CLIENT && isPendingInvite(prior, now)) {
        throw new ConflictError(
            'A pending client invitation exists for this address. Revoke it on the Members page first.',
            { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        );
    }
}

/**
 * Write the invitation of a Client, inside the caller's tenant transaction
 * (Infleqt Audit 2c). Its only caller is `inviteClientPerson`
 * (`usecases/client-people.ts`), which has already refused a workspace
 * outside the audit edition. The role never travels through
 * `createInviteToken`, whose writers' list still refuses it.
 *
 * The invitation carries the Client's level to the membership. Refuses,
 * before anything is written (owner decision 51):
 *   - an address whose membership here, ACTIVE or not, is in another role:
 *     somebody is never both the firm's and the client's in one workspace;
 *   - an ACTIVE Client;
 *   - a pending invitation for another role.
 * A pending Client invitation for the address is re-issued with the new level.
 */
export async function writeClientInviteInTx(
    db: PrismaTx,
    ctx: RequestContext,
    email: string,
    level: ClientLevel,
    now: Date,
): Promise<CreateInviteResult> {
    assertCanManageMembers(ctx);
    if (!isClientLevel(level)) throw badRequest('Choose a level for this person: manager or contributor.');
    // The invitation ends with its sender's membership (`usecases/leaver-access.ts`).
    await lockActiveMaker(db, ctx);
    const normalizedEmail = email.toLowerCase().trim();

    const existingUser = await db.user.findUnique({
        where: { emailHash: hashForLookup(normalizedEmail) },
        select: { id: true },
    });
    if (existingUser) {
        const existing = await db.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId: existingUser.id } },
            select: { status: true, role: true },
        });
        if (existing && existing.role !== CLIENT) {
            throw new ConflictError(
                'This person already belongs to this workspace in another role, so they cannot be invited as a client.',
                { reason: CLIENT_INVITE_OTHER_ROLE },
            );
        }
        if (existing?.status === 'ACTIVE') {
            throw badRequest('User is already a member of this tenant');
        }
    }

    const prior = await db.tenantInvite.findUnique({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        select: { id: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true },
    });
    if (prior && prior.role !== CLIENT && isPendingInvite(prior, now)) {
        throw new ConflictError(
            'A pending invitation for this address is for another role. Revoke it on the Members page first.',
            { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        );
    }
    if (prior) {
        // A grant left on a closed External auditor invitation never rides
        // along with the row this one reuses.
        await db.externalAuditorGrant.deleteMany({ where: { tenantId: ctx.tenantId, inviteId: prior.id } });
        // Nor a module seat the reused row's earlier invitation reserves
        // (P12.1c): this role takes no seat.
        await releaseInviteReservationsInTx(db, prior.id, 'INVITE_REPLACED');
    }

    const { token, tokenHash } = mintInviteToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const inv = await db.tenantInvite.upsert({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        create: {
            tenantId: ctx.tenantId,
            email: normalizedEmail,
            role: CLIENT,
            clientLevel: level,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
        },
        update: {
            role: CLIENT,
            clientLevel: level,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
            revokedAt: null,
            acceptedAt: null,
        },
        select: INVITE_SELECT,
    });

    await logEvent(db, ctx, {
        action: 'MEMBER_INVITED',
        entityType: 'TenantInvite',
        entityId: inv.id,
        // No address (#5950): the row names the invite.
        details: `Invited as ${CLIENT}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantInvite',
            operation: 'created',
            after: { inviteId: inv.id, role: CLIENT, clientLevel: level, expiresAt: expiresAt.toISOString() },
            summary: `Invited as ${CLIENT}`,
        },
    });

    recordInviteSent();
    return { invite: inv, url: `/invite/${token}` };
}

// ─── Guests of a project (module map, 8.4g) ──────────────────────────

/** The role value a project guest's invitation carries. */
const PROJECT_GUEST = 'PROJECT_GUEST' as const satisfies Role;

/** Somebody who belongs to the workspace already, in a role of its own: a project is opened to them as to a colleague. */
export const PROJECT_GUEST_IS_A_MEMBER = 'PROJECT_GUEST_IS_A_MEMBER' as const;
/** A membership here that somebody deactivated: only the Members page brings it back. */
export const PROJECT_GUEST_WAS_DEACTIVATED = 'PROJECT_GUEST_WAS_DEACTIVATED' as const;
/** Redemption: the person is an ACTIVE member of the workspace in another role. */
export const PROJECT_GUEST_INVITE_ACTIVE_MEMBER = 'PROJECT_GUEST_INVITE_ACTIVE_MEMBER' as const;
/** Redemption: none of its projects can be opened by it any more. */
export const PROJECT_GUEST_INVITE_OPENS_NOTHING = 'PROJECT_GUEST_INVITE_OPENS_NOTHING' as const;

/** What inviting an address as a guest came to. */
export type GuestInviteWritten =
    /** They are an ACTIVE guest of the workspace: no invitation, the caller gives them the project at once. */
    | { standing: 'GUEST'; userId: string }
    /** The invitation, with a new link. `added`: one that still waited, whose other projects stand. */
    | { standing: 'INVITED'; added: boolean; invite: InviteRecord; url: string };

/**
 * Write the invitation of a guest, inside the caller's tenant transaction. Its only
 * caller is the Islestone module's `inviteProjectGuest`, through `usecases/module-guests.ts`:
 * it has asked who may invite, whether the workspace has guests, and how many, and it
 * writes the project and the level beside the invitation in the same transaction, for an
 * invitation with no project opens nothing. The role never travels through
 * `createInviteToken`, whose writers' list still refuses it.
 *
 * Asked again here is what Platform knows: the key of whoever invites, since it is not
 * `admin.members`, and that nobody of the workspace becomes a guest of it. Refuses,
 * before anything is written:
 *   - a workspace whose edition has no guests (an audit firm's);
 *   - an address whose membership here is in another role, ACTIVE or not;
 *   - a guest whose membership was deactivated: whoever may invite to a project does not
 *     undo what an administrator of the workspace did;
 *   - a pending invitation for another role.
 */
export async function writeProjectGuestInviteInTx(
    db: PrismaTx,
    ctx: RequestContext,
    email: string,
    now: Date,
): Promise<GuestInviteWritten> {
    if (!ctx.appPermissions.pm_projects.manage_members) {
        throw forbidden('You may not invite guests to a project.');
    }
    await assertEditionAdmitsTenantRole({ tenantId: ctx.tenantId }, PROJECT_GUEST);
    // The invitation ends with its sender's membership (`usecases/leaver-access.ts`).
    await lockActiveMaker(db, ctx);
    const normalizedEmail = email.toLowerCase().trim();

    const existingUser = await db.user.findUnique({
        where: { emailHash: hashForLookup(normalizedEmail) },
        select: { id: true },
    });
    if (existingUser) {
        // Held against a removal under way: the caller writes a row that names it.
        await db.$executeRaw`SELECT 1 FROM "TenantMembership" WHERE "tenantId" = ${ctx.tenantId} AND "userId" = ${existingUser.id} FOR KEY SHARE`;
        const existing = await db.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId: existingUser.id } },
            select: { status: true, role: true },
        });
        if (existing && existing.role !== PROJECT_GUEST) {
            throw new ConflictError(
                'This person belongs to this workspace already, so they cannot be a guest of it.',
                { reason: PROJECT_GUEST_IS_A_MEMBER },
            );
        }
        if (existing && existing.status !== 'ACTIVE') {
            throw new ConflictError(
                'This guest was deactivated in this workspace. Remove them on the Members page first, then invite them again.',
                { reason: PROJECT_GUEST_WAS_DEACTIVATED },
            );
        }
        if (existing) return { standing: 'GUEST', userId: existingUser.id };
    }

    const prior = await db.tenantInvite.findUnique({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        select: { id: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true },
    });
    const waits = prior !== null && isPendingInvite(prior, now);
    if (waits && prior.role !== PROJECT_GUEST) {
        throw new ConflictError(
            'A pending invitation for this address is for another role. Revoke it on the Members page first.',
            { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        );
    }
    if (prior) {
        // As every invitation that takes over the row of a closed one.
        await db.externalAuditorGrant.deleteMany({ where: { tenantId: ctx.tenantId, inviteId: prior.id } });
        await releaseInviteReservationsInTx(db, prior.id, 'INVITE_REPLACED');
    }

    const { token, tokenHash } = mintInviteToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const inv = await db.tenantInvite.upsert({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        create: {
            tenantId: ctx.tenantId,
            email: normalizedEmail,
            role: PROJECT_GUEST,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
        },
        update: {
            role: PROJECT_GUEST,
            clientLevel: null,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
            revokedAt: null,
            acceptedAt: null,
        },
        select: INVITE_SELECT,
    });

    await logEvent(db, ctx, {
        action: 'MEMBER_INVITED',
        entityType: 'TenantInvite',
        entityId: inv.id,
        // No address (#5950): the row names the invite. The project and the
        // level are in the module's own entry, `PROJECT_GUEST_INVITED`.
        details: `Invited as ${PROJECT_GUEST}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantInvite',
            operation: 'created',
            after: { inviteId: inv.id, role: PROJECT_GUEST, expiresAt: expiresAt.toISOString() },
            summary: `Invited as ${PROJECT_GUEST}`,
        },
    });

    recordInviteSent();
    return { standing: 'INVITED', added: waits, invite: inv, url: `/invite/${token}` };
}

/**
 * Withdraw a guest's invitation that opens no project any more, inside the caller's
 * transaction (`usecases/module-guests.ts`). False when it was not pending, or is not a
 * guest's.
 */
export async function withdrawProjectGuestInviteInTx(db: PrismaTx, ctx: RequestContext, inviteId: string, now: Date): Promise<boolean> {
    const guests = await db.tenantInvite.count({ where: { id: inviteId, tenantId: ctx.tenantId, role: { equals: 'PROJECT_GUEST' } } });
    if (guests === 0 || !(await revokePendingInviteInTx(db, ctx.tenantId, inviteId, now))) return false;
    await logEvent(db, ctx, {
        action: 'MEMBER_INVITE_REVOKED',
        entityType: 'TenantInvite',
        entityId: inviteId,
        details: 'Revoked invite',
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantInvite',
            operation: 'deleted',
            summary: 'Revoked invite',
            after: { inviteId, role: PROJECT_GUEST },
        },
    });
    return true;
}

// ─── External auditor invitations (#6044) ────────────────────────────

/** The role value an External auditor's invitation carries. */
const EXTERNAL_AUDITOR = 'EXTERNAL_AUDITOR' as const satisfies Role;

/** A pending invite for this address is for a role other than the one asked. */
export const INVITE_PENDING_FOR_ANOTHER_ROLE = 'INVITE_PENDING_FOR_ANOTHER_ROLE' as const;
/** Redemption: the person is already an ACTIVE member of the workspace. */
export const EXTERNAL_AUDITOR_INVITE_ACTIVE_MEMBER = 'EXTERNAL_AUDITOR_INVITE_ACTIVE_MEMBER' as const;
/** Redemption: the invitation's grant is gone or revoked. */
export const EXTERNAL_AUDITOR_INVITE_HAS_NO_GRANT = 'EXTERNAL_AUDITOR_INVITE_HAS_NO_GRANT' as const;

/** Whether the invitation can still be accepted. */
export function isPendingInvite(
    invite: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
    now: Date,
): boolean {
    return invite.acceptedAt === null && invite.revokedAt === null && invite.expiresAt > now;
}

/**
 * Write the invitation of an External auditor, inside the caller's tenant
 * transaction (#6044). Its only caller is `inviteExternalAuditor`
 * (`usecases/external-auditors.ts`), which writes the grant in the same
 * transaction — an External auditor's invitation never exists without one.
 *
 * The role never travels through `createInviteToken`, whose writers' list
 * (`ASSIGNABLE_TENANT_ROLES`) still refuses it, so the members page cannot
 * invite one. Refuses, before anything is written:
 *   - an address that is already an ACTIVE member, in any role;
 *   - an earlier membership carrying a custom role (an External auditor holds
 *     none, a CHECK backs it);
 *   - an earlier membership in a role only an OWNER manages, unless the caller
 *     holds `admin.owner_management` (the members page's rule);
 *   - a pending invitation for another role.
 * A pending External auditor invitation for the address is re-issued: new
 * token and expiry, and the caller writes its new grant (the old one is
 * removed here).
 */
export async function writeExternalAuditorInviteInTx(
    db: PrismaTx,
    ctx: RequestContext,
    email: string,
    now: Date,
): Promise<CreateInviteResult> {
    assertCanManageMembers(ctx);
    // The invitation ends with its sender's membership (`usecases/leaver-access.ts`).
    await lockActiveMaker(db, ctx);
    const normalizedEmail = email.toLowerCase().trim();

    const existingUser = await db.user.findUnique({
        where: { emailHash: hashForLookup(normalizedEmail) },
        select: { id: true },
    });
    if (existingUser) {
        const existing = await db.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId: existingUser.id } },
            select: { status: true, role: true, customRoleId: true },
        });
        if (existing?.status === 'ACTIVE') {
            throw badRequest('User is already a member of this tenant');
        }
        refuseClientMembershipMove(existing?.role);
        refuseGuestMembershipMove(existing?.role);
        if (existing?.customRoleId) {
            throw new ConflictError(
                'This person’s earlier membership carries a custom role, which an External auditor cannot hold. Remove it on the Members page first.',
                { reason: BUILT_IN_SCOPE_REFUSAL },
            );
        }
        if (existing && isOwnerManagedRole(existing.role) && !ctx.appPermissions.admin.owner_management) {
            throw forbidden(
                'Only an OWNER may invite this person: their earlier membership holds a role only an OWNER manages.',
            );
        }
    }

    const prior = await db.tenantInvite.findUnique({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        select: { id: true, role: true, acceptedAt: true, revokedAt: true, expiresAt: true },
    });
    if (prior && prior.role !== EXTERNAL_AUDITOR && isPendingInvite(prior, now)) {
        throw new ConflictError(
            'A pending invitation for this address is for another role. Revoke it on the Members page first.',
            { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        );
    }
    if (prior) {
        // The re-issued invitation gets the grant the caller writes next.
        await db.externalAuditorGrant.deleteMany({ where: { tenantId: ctx.tenantId, inviteId: prior.id } });
        // Nor a module seat the reused row's earlier invitation reserves
        // (P12.1c): this role takes no seat.
        await releaseInviteReservationsInTx(db, prior.id, 'INVITE_REPLACED');
    }

    const { token, tokenHash } = mintInviteToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const inv = await db.tenantInvite.upsert({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: normalizedEmail } },
        create: {
            tenantId: ctx.tenantId,
            email: normalizedEmail,
            role: EXTERNAL_AUDITOR,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
        },
        update: {
            role: EXTERNAL_AUDITOR,
            clientLevel: null,
            tokenHash,
            invitedById: ctx.userId,
            expiresAt,
            revokedAt: null,
            acceptedAt: null,
        },
        select: INVITE_SELECT,
    });

    await logEvent(db, ctx, {
        action: 'MEMBER_INVITED',
        entityType: 'TenantInvite',
        entityId: inv.id,
        // No address (#5950): the row names the invite.
        details: `Invited as ${EXTERNAL_AUDITOR}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantInvite',
            operation: 'created',
            after: { inviteId: inv.id, role: EXTERNAL_AUDITOR, expiresAt: expiresAt.toISOString() },
            summary: `Invited as ${EXTERNAL_AUDITOR}`,
        },
    });

    recordInviteSent();
    return { invite: inv, url: `/invite/${token}` };
}

/** Revoke a still-pending invite, inside the caller's transaction. True when one was. */
export async function revokePendingInviteInTx(
    db: PrismaTx,
    tenantId: string,
    inviteId: string,
    now: Date,
): Promise<boolean> {
    const { count } = await db.tenantInvite.updateMany({
        where: { id: inviteId, tenantId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
    });
    if (count === 1) await releaseInviteReservationsInTx(db, inviteId, 'INVITE_REVOKED');
    return count === 1;
}

const sentBy = ({ tenantIds, makers }: LeaverScope, now: Date) =>
    ({ tenantId: { in: tenantIds }, invitedById: makers, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } }) satisfies Prisma.TenantInviteWhereInput;

/**
 * The open invitations a person sent, which end with their membership
 * (`usecases/leaver-access.ts`, the only caller, which writes the audit row).
 * One statement whoever's and however many: each lives seven days, so somebody
 * may leave hundreds. A colleague who has just invited the address again is its
 * sender now, and keeps it.
 */
export const sentInvitations: LeaverAccessSource = {
    count: async (db, scope, now) =>
        (await db.tenantInvite.groupBy({ by: ['tenantId', 'invitedById'], where: sentBy(scope, now), _count: true })).map((r) => ({
            tenantId: r.tenantId, userId: r.invitedById, count: r._count,
        })),
    read: async (db, scope, now, take) =>
        (await db.tenantInvite.findMany({
            where: sentBy(scope, now),
            select: { id: true, tenantId: true, invitedById: true, email: true, createdAt: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
        })).map((r) => ({ id: r.id, tenantId: r.tenantId, userId: r.invitedById, name: r.email, createdAt: r.createdAt, lastUsedAt: null })),
    stop: async (db, { tenantId }, makers, now) => {
        const revoked = await db.tenantInvite.updateManyAndReturn({
            where: sentBy({ tenantIds: [tenantId], makers: { in: makers } }, now),
            data: { revokedAt: now },
            select: { id: true, invitedById: true },
        });
        // Each hands back the module seat it reserved.
        await releaseReservationsOfInvitesInTx(db, revoked.map((r) => r.id));
        return revoked.map((r) => ({ id: r.id, userId: r.invitedById }));
    },
};

/** An invitation withdrawn because the person it was for left the firm. */
export interface WithdrawnInvite {
    inviteId: string;
    tenantId: string;
    role: Role;
}

/**
 * Revoke the pending invitations to an audit firm's clients addressed to a
 * person who leaves the firm, or becomes its staff: one is redeemed by its
 * link, or by signing in, and would put them back on the client. A Client's
 * and an External auditor's stay, as their memberships do.
 */
export async function withdrawLeaverInvitesInTx(
    db: PrismaTx,
    organizationId: string,
    userId: string,
): Promise<WithdrawnInvite[]> {
    const person = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!person?.email) return [];
    const pending = await db.tenantInvite.findMany({
        where: {
            email: person.email.toLowerCase().trim(),
            acceptedAt: null,
            revokedAt: null,
            role: { notIn: [...CONFINED_ROLES] },
            tenant: { organizationId },
        },
        select: { id: true, tenantId: true, role: true },
    });
    const now = new Date();
    const withdrawn: WithdrawnInvite[] = [];
    for (const { id, tenantId, role } of pending) {
        if (await revokePendingInviteInTx(db, tenantId, id, now)) withdrawn.push({ inviteId: id, tenantId, role });
    }
    return withdrawn;
}

// ─── SCIM invitations ────────────────────────────────────────────────

/** What SCIM reads of an invitation it keeps as a user resource. */
export const SCIM_INVITE_SELECT = {
    id: true,
    email: true,
    role: true,
    acceptedAt: true,
    revokedAt: true,
    expiresAt: true,
    createdAt: true,
    updatedAt: true,
} as const satisfies Prisma.TenantInviteSelect;

export type ScimInvite = Prisma.TenantInviteGetPayload<{ select: typeof SCIM_INVITE_SELECT }>;

/**
 * Keep this address as a SCIM user resource, and invite the person when no
 * invitation to them is in force.
 *
 * For a person who has an account but no tie to this workspace: its identity
 * provider may ask them to join, and they join by accepting. The caller
 * (`usecases/scim-invited-users.ts`) has established that they hold no
 * membership here. There is one row per address, so the resource keeps one
 * id however often it is withdrawn and asked for again.
 *
 * An invitation in force stands as it is, whoever sent it and at whatever
 * role: a directory that syncs every few minutes neither replaces an
 * administrator's invitation nor makes the link already sent stop working.
 *
 * `invite: false` keeps the resource without inviting anybody (SCIM said
 * `active: false`).
 *
 * @returns the invitation, its link when this call made a new one, and
 *   whether SCIM knew the address already.
 */
export async function inviteThroughScim(input: {
    tenantId: string;
    email: string;
    role: ScimAssignableRole;
    invite: boolean;
    now: Date;
}): Promise<{ invite: ScimInvite; url: string | null; known: boolean }> {
    const { tenantId, role, now } = input;
    const email = input.email.toLowerCase().trim();
    // Nobody in particular sends it, and the column names a user.
    const invitedById = await ensureTenantSystemUser(tenantId);
    const { token, tokenHash } = mintInviteToken();

    const result = await prisma.$transaction(async (tx) => {
        // One at a time per address: two pushes at once would each find no
        // invitation in force, and only the later link would work.
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `scim-invite:${tenantId}:${email}`);
        const prior = await tx.tenantInvite.findUnique({
            where: { tenantId_email: { tenantId, email } },
            select: { ...SCIM_INVITE_SELECT, scimProvisionedAt: true },
        });
        const known = prior !== null && prior.scimProvisionedAt !== null;
        if (prior && (!input.invite || isPendingInvite(prior, now))) {
            const invite = known
                ? prior
                : await tx.tenantInvite.update({
                      where: { id: prior.id },
                      data: { scimProvisionedAt: now },
                      select: SCIM_INVITE_SELECT,
                  });
            return { invite, known, sent: false };
        }
        if (prior) {
            // As every re-issue does: neither a grant nor a module seat left
            // on the closed invitation rides along with the row it reuses.
            await tx.externalAuditorGrant.deleteMany({ where: { tenantId, inviteId: prior.id } });
            await releaseInviteReservationsInTx(tx, prior.id, 'INVITE_REPLACED');
        }
        const issued = {
            role,
            clientLevel: null,
            tokenHash,
            invitedById,
            expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
            acceptedAt: null,
            revokedAt: input.invite ? null : now,
            scimProvisionedAt: prior?.scimProvisionedAt ?? now,
        };
        const invite = await tx.tenantInvite.upsert({
            where: { tenantId_email: { tenantId, email } },
            create: { tenantId, email, ...issued },
            update: issued,
            select: SCIM_INVITE_SELECT,
        });
        return { invite, known, sent: input.invite };
    });

    if (result.sent) recordInviteSent();
    return { invite: result.invite, known: result.known, url: result.sent ? `/invite/${token}` : null };
}

/** Withdraw a SCIM user's invitation. False when it was no longer pending. */
export async function withdrawScimInvite(tenantId: string, inviteId: string, now: Date): Promise<boolean> {
    return prisma.$transaction((tx) => revokePendingInviteInTx(tx, tenantId, inviteId, now));
}

/**
 * Change the role a SCIM user joins at. Only a pending invitation, and only
 * from a role SCIM may itself assign: one an administrator sent for a higher
 * role is theirs to change, as such a membership is.
 */
export async function setScimInviteRole(
    tenantId: string,
    inviteId: string,
    role: ScimAssignableRole,
    now: Date,
): Promise<boolean> {
    const { count } = await prisma.tenantInvite.updateMany({
        where: {
            id: inviteId,
            tenantId,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
            role: { in: [...SCIM_ASSIGNABLE_ROLES] },
        },
        data: { role },
    });
    return count === 1;
}

// ─── revokeInvite ────────────────────────────────────────────────────

/**
 * Revoke a pending invite by setting revokedAt.
 *
 * 404 if the invite does not exist, belongs to another tenant, or is
 * already accepted/revoked.
 */
export async function revokeInvite(
    ctx: RequestContext,
    input: { inviteId: string },
): Promise<void> {
    assertCanManageMembers(ctx);

    await runInTenantContext(ctx, async (db) => {
        const invite = await db.tenantInvite.findFirst({
            where: {
                id: input.inviteId,
                tenantId: ctx.tenantId,
                acceptedAt: null,
                revokedAt: null,
            },
        });

        if (!invite) throw notFound('Invite not found or already accepted/revoked.');

        const revoked = await db.tenantInvite.update({
            where: { id: input.inviteId },
            data: { revokedAt: new Date() },
        });
        // A seat the invitation reserves goes back with it (P12.1c).
        const seatsReleased = await releaseInviteReservationsInTx(db, revoked.id, 'INVITE_REVOKED');

        await logEvent(db, ctx, {
            action: 'MEMBER_INVITE_REVOKED',
            entityType: 'TenantInvite',
            entityId: revoked.id,
            // The invite by id, never its address (#5950).
            details: 'Revoked invite',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantInvite',
                operation: 'deleted',
                summary: 'Revoked invite',
                after: {
                    inviteId: revoked.id,
                    role: revoked.role,
                    ...(seatsReleased > 0 ? { seatsReleased } : {}),
                },
            },
        });
    });
}

// ─── listPendingInvites ──────────────────────────────────────────────

/**
 * List pending (non-expired, non-revoked, non-accepted) invites for
 * the calling tenant. Whoever may read this list may not thereby accept an
 * invitation on it, so it carries no link and nothing one could be made from.
 */
export async function listPendingInvites(ctx: RequestContext) {
    assertCanViewAdminSettings(ctx);

    return runInTenantContext(ctx, (db) =>
        db.tenantInvite.findMany({
            where: {
                tenantId: ctx.tenantId,
                acceptedAt: null,
                revokedAt: null,
                expiresAt: { gt: new Date() },
            },
            select: {
                ...INVITE_SELECT,
                invitedBy: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: 'desc' },
        })
    );
}

// ─── previewInviteByToken ────────────────────────────────────────────

export interface InvitePreview {
    tenantName: string;
    tenantSlug: string;
    role: Role;
    /** The workspace's product edition, for the role's name (Infleqt Audit 1c). */
    edition: ProductEdition;
    expiresAt: Date;
    /** True iff the signed-in user's email matches the invite email. */
    matchesSession: boolean;
    /**
     * The projects a guest's invitation opens (module map, 8.4g), by name, for
     * the person it was sent to alone: null for every other invitation, and for
     * whoever only holds the link. Empty: it opens none any more.
     */
    projects: readonly string[] | null;
}

/**
 * Public preview of an invite by raw token.
 *
 * Returns null for expired / revoked / accepted / not-found invites
 * so the caller can surface a 410 / 404 without exposing internals.
 * No audit entry — preview is idempotent + side-effect-free.
 *
 * @param token       The raw base64url invite token from the URL.
 * @param sessionEmail Email of the currently signed-in user, or null.
 */
export async function previewInviteByToken(
    token: string,
    sessionEmail: string | null,
): Promise<InvitePreview | null> {
    const invite = await prisma.tenantInvite.findUnique({
        where: { tokenHash: hashInviteToken(token) },
        include: {
            tenant: { select: { name: true, slug: true, organization: { select: { productEdition: true } } } },
        },
    });

    if (!invite) return null;
    if (invite.revokedAt) return null;
    if (invite.acceptedAt) return null;
    if (invite.expiresAt < new Date()) return null;

    const matchesSession =
        sessionEmail !== null &&
        invite.email.toLowerCase().trim() === sessionEmail.toLowerCase().trim();

    return {
        tenantName: invite.tenant.name,
        tenantSlug: invite.tenant.slug,
        role: invite.role,
        edition: coerceEdition(invite.tenant.organization?.productEdition ?? null),
        expiresAt: invite.expiresAt,
        matchesSession,
        projects: matchesSession && invite.role === PROJECT_GUEST ? await (await loadGuestInvites()).opens(invite) : null,
    };
}

// ─── inviteSignInOutcome ─────────────────────────────────────────────

export type InviteSignInOutcome =
    | { kind: 'ACCEPTED'; slug: string }
    | { kind: 'PENDING' }
    | { kind: 'REFUSED'; reason: InviteRefusal; tenantName: string | null };

/**
 * What became of an invite that "Sign in to accept" handed to the sign-in
 * callback (#4689).
 *
 * The callback redeems the `inflect_invite_token` cookie and, on a refusal,
 * only logs it: no response reaches the person, and an email mismatch has
 * already burnt the invite. So `/invite/result`, where that flow lands after
 * sign-in, reads the invite's stored state and the signed-in user's
 * membership to say what happened:
 *
 *   - ACCEPTED: the user holds an ACTIVE membership in the invite's workspace
 *     and the invite is spent.
 *   - PENDING: the invite is still live (the callback did not redeem it), so
 *     the invite page can offer Accept again.
 *   - REFUSED: the reason the redemption would have given.
 *
 * Reads only the one invite the caller's own cookie names, and answers about
 * the caller alone, so it discloses nothing the invite link did not.
 */
export async function inviteSignInOutcome(input: {
    token: string;
    userId: string;
    userEmail: string;
}): Promise<InviteSignInOutcome> {
    const invite = await prisma.tenantInvite.findUnique({
        where: { tokenHash: hashInviteToken(input.token) },
        select: {
            tenantId: true,
            email: true,
            role: true,
            acceptedAt: true,
            revokedAt: true,
            expiresAt: true,
            tenant: { select: { name: true, slug: true } },
        },
    });
    if (!invite) return { kind: 'REFUSED', reason: 'INVITE_NOT_FOUND', tenantName: null };

    const tenantName = invite.tenant.name;
    if (invite.revokedAt) return { kind: 'REFUSED', reason: 'INVITE_REVOKED', tenantName };

    if (invite.acceptedAt) {
        const membership = await prisma.tenantMembership.findFirst({
            where: { tenantId: invite.tenantId, userId: input.userId, status: 'ACTIVE' },
            select: { id: true },
        });
        if (membership) return { kind: 'ACCEPTED', slug: invite.tenant.slug };
        const sameEmail =
            invite.email.toLowerCase().trim() === input.userEmail.toLowerCase().trim();
        return {
            kind: 'REFUSED',
            // A guest's (module map, 8.4g) is not completed when it opens no project any more.
            reason: !sameEmail ? 'INVITE_EMAIL_MISMATCH' : invite.role === PROJECT_GUEST ? PROJECT_GUEST_INVITE_OPENS_NOTHING : 'INVITE_NOT_COMPLETED',
            tenantName,
        };
    }

    if (invite.expiresAt < new Date()) return { kind: 'REFUSED', reason: 'INVITE_EXPIRED', tenantName };
    return { kind: 'PENDING' };
}

// ─── redeemInvite ────────────────────────────────────────────────────

export interface RedeemResult {
    tenantId: string;
    slug: string;
    role: Role;
}

/**
 * Atomically consume an invite and create (or reactivate) the membership.
 *
 * Security contract:
 *   - Uses `$transaction` with an `updateMany` predicate that acts as a
 *     SELECT-FOR-UPDATE-style atomic claim. Exactly one concurrent caller
 *     wins; the rest get a 410 Gone.
 *   - Email binding is strict (case-insensitive): if the redeemer's
 *     email does not match the invite, the invite is burnt (prevents
 *     token forwarding) and a 403 is thrown. The inviter must re-invite.
 *   - Runs outside any tenant RLS context (the caller is not yet a
 *     tenant member). Uses the default Prisma client with superuser
 *     credentials so RLS is bypassed for this write.
 *   - The audit entry is emitted AFTER the outer $transaction commits,
 *     because appendAuditEntry opens its own advisory-locked $transaction
 *     and must not be called from inside another $transaction.
 *
 * @param input.token      Raw token from the URL.
 * @param input.userId     The signed-in user's ID.
 * @param input.userEmail  The signed-in user's email (for binding check).
 */
export async function redeemInvite(input: {
    token: string;
    userId: string;
    userEmail: string;
}): Promise<RedeemResult> {
    await assertRedeemerExists(input.userId);
    const tokenHash = hashInviteToken(input.token);

    // Step 1 runs standalone so that email-mismatch (step 3) BURNS the
    // invite — the throw in step 3 must NOT roll back the claim. If we
    // put everything in a single $transaction, Prisma would undo the
    // acceptedAt write on throw, and a token leak could be recycled.

    // ── Step 1: atomic claim (standalone commit) ─────────────────────
    // updateMany with the liveness predicates is the "test-and-set":
    // the first caller whose WHERE matches wins count=1; subsequent
    // callers (same token, concurrent) see acceptedAt already set
    // and get count=0.
    const claim = await prisma.tenantInvite.updateMany({
        where: {
            tokenHash,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
    });

    if (claim.count !== 1) {
        // Look up why for a precise error message.
        const inv = await prisma.tenantInvite.findUnique({
            where: { tokenHash },
            select: { acceptedAt: true, revokedAt: true, expiresAt: true },
        });
        if (!inv) throw notFound('Invite not found', { reason: 'INVITE_NOT_FOUND' satisfies InviteRefusal });
        if (inv.revokedAt) throw gone('Invite has been revoked', { reason: 'INVITE_REVOKED' satisfies InviteRefusal });
        if (inv.expiresAt < new Date()) throw gone('Invite has expired', { reason: 'INVITE_EXPIRED' satisfies InviteRefusal });
        if (inv.acceptedAt) throw gone('Invite has already been redeemed', { reason: 'INVITE_ALREADY_REDEEMED' satisfies InviteRefusal });
        throw internal('Invite redemption race condition');
    }

    // ── Step 2: re-fetch to get all needed fields ─────────────────
    const invite = await prisma.tenantInvite.findUnique({
        where: { tokenHash },
        select: {
            id: true,
            tenantId: true,
            email: true,
            role: true,
            clientLevel: true,
            invitedById: true,
            createdAt: true,
        },
    });
    if (!invite) throw internal('Invariant: invite disappeared mid-redemption');

    // ── Step 3: email binding ─────────────────────────────────────
    // If the redeemer's email doesn't match the invite email, the
    // invite IS NOW BURNT (acceptedAt committed in Step 1). Leave it
    // so a leaked token cannot be recycled by the real invitee or
    // anyone else. The inviter must issue a fresh invite.
    if (
        invite.email.toLowerCase().trim() !==
        input.userEmail.toLowerCase().trim()
    ) {
        throw forbidden(
            'Invite email does not match signed-in user. ' +
                'Ask your admin to send a new invite to your email address.',
            { reason: 'INVITE_EMAIL_MISMATCH' satisfies InviteRefusal },
        );
    }

    // ── Step 4 onwards: create the membership + audit + metric. The
    //   invite is already claimed (acceptedAt committed in Step 1); a
    //   failure here leaves it burnt, which is the safe failure mode.
    //   Opening the link and accepting is the person's own act.
    return finalizeInviteRedemption(invite, input.userId, { joinedByOwnAct: true });
}

// ─── finalizeInviteRedemption (shared tail) ──────────────────────────

/**
 * Turn an already-CLAIMED invite (acceptedAt committed by the caller)
 * into an ACTIVE membership, audit it, record the metric, and return
 * the redirect data. Shared by both redemption entry points:
 *   - redeemInvite (token-bound, from the /invite/:token flow), and
 *   - redeemPendingInvitesByEmail (verified-email-bound, at sign-in).
 *
 * The caller is responsible for the atomic claim (Step 1) and any
 * binding check (email match). By the time we're here, the grant is
 * authorised — this just materialises it.
 *
 * `joinedByOwnAct` says whether this redemption records that the person
 * themselves joined (`TenantMembership.acceptedAt`), which is what lets an
 * administrator here act on their account (`@/lib/auth/membership-agreement`).
 * It is only ever added: an earlier record stands.
 *
 * The membership upsert + slug lookup run in one $transaction; the
 * audit call runs AFTER it commits because appendAuditEntry opens its
 * own advisory-locked $transaction and must not nest.
 */
async function finalizeInviteRedemption(
    invite: {
        id: string;
        tenantId: string;
        role: Role;
        clientLevel: ClientLevel | null;
        invitedById: string | null;
        createdAt: Date;
    },
    userId: string,
    { joinedByOwnAct }: { joinedByOwnAct: boolean },
): Promise<RedeemResult> {
    // The read-side half of `createInviteToken`'s refusal: an invite row
    // carrying a role no invite may write (AI_ADMIN, #3699 — one written around
    // the usecase) materialises no membership. The caller has already claimed it, so it
    // stays burnt — the safe failure mode this tail already documents.
    // An External auditor's invitation is the one exception (#6044): it is
    // written only with its grant, and redeems only while that grant stands.
    const externalAuditor = invite.role === EXTERNAL_AUDITOR;
    // A Client's invitation is the second (Infleqt Audit 2c): written only by
    // `writeClientInviteInTx`, with its level, and redeemed only in a
    // workspace of the audit edition.
    const client = invite.role === CLIENT;
    // A project guest's is the third (module map, 8.4g): written only by
    // `writeProjectGuestInviteInTx`, beside the projects it opens, and redeemed
    // only while the Islestone module says that one of them still may be.
    const guest = invite.role === PROJECT_GUEST;
    if (!externalAuditor && !client && !guest && !isAssignableTenantRole(invite.role)) {
        throw badRequest(unassignableRoleMessage(invite.role));
    }
    if (client) {
        if (!invite.clientLevel || !isClientLevel(invite.clientLevel)) {
            throw badRequest('This invitation carries no level. Ask for a new invitation.');
        }
        if ((await readTenantEdition({ tenantId: invite.tenantId })) !== 'AUDIT') {
            throw new ConflictError('This workspace no longer takes clients. Ask for a new invitation.', {
                reason: CLIENT_INVITE_NOT_IN_EDITION,
            });
        }
    }
    // An invite written before the firm moved to the audit edition still
    // writes only the edition's roles (1c).
    await assertEditionAdmitsTenantRole({ tenantId: invite.tenantId }, invite.role);

    const txResult = await prisma.$transaction(async (tx) => {
        if (guest) await (await loadGuestInvites()).hold(tx, invite.tenantId);
        // An invite never changes the role of a membership that is already
        // ACTIVE (#5318). `createInviteToken` refuses to invite an ACTIVE
        // member; this is the redemption-side half, for a person who became
        // ACTIVE by another path (SSO JIT, SCIM, the members page) while the
        // invite sat unaccepted. Redeeming it used to reset their role to the
        // invite's, unaudited: a demotion of a since-promoted member, or an
        // escalation by an invite issued at a higher role. The claim is
        // already committed, so the invite is consumed and the role stands.
        const current = await tx.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: invite.tenantId, userId } },
            select: { id: true, status: true, role: true, customRoleId: true, acceptedAt: true },
        });
        const acceptedAt = current?.acceptedAt ?? (joinedByOwnAct ? new Date() : null);
        // An External auditor's invitation never lands on an ACTIVE member
        // (#6044): the person keeps the role they hold, and the invitation,
        // already claimed, stays spent. Its grant attaches to nobody.
        let grantId: string | null = null;
        if (externalAuditor) {
            if (current?.status === 'ACTIVE') {
                throw new ConflictError(
                    'You are already a member of this workspace, so this External auditor invitation cannot be used.',
                    { reason: EXTERNAL_AUDITOR_INVITE_ACTIVE_MEMBER },
                );
            }
            const grant = await tx.externalAuditorGrant.findFirst({
                where: { tenantId: invite.tenantId, inviteId: invite.id },
                select: { id: true, revokedAt: true },
            });
            if (!grant || grant.revokedAt) {
                throw new ConflictError(
                    'This invitation no longer grants access. Ask for a new invitation.',
                    { reason: EXTERNAL_AUDITOR_INVITE_HAS_NO_GRANT },
                );
            }
            grantId = grant.id;
        }
        // A Client's invitation never lands on an ACTIVE member, nor on a
        // membership in another role (owner decision 51): somebody is never
        // both the firm's and the client's in one workspace. And no other
        // invitation moves a Client's membership into a firm role (2a).
        if (client) {
            if (current?.status === 'ACTIVE') {
                throw new ConflictError(
                    'You are already a member of this workspace, so this client invitation cannot be used.',
                    { reason: CLIENT_INVITE_ACTIVE_MEMBER },
                );
            }
            if (current && current.role !== CLIENT) {
                throw new ConflictError(
                    'You already belong to this workspace in another role, so this client invitation cannot be used.',
                    { reason: CLIENT_INVITE_OTHER_ROLE },
                );
            }
        } else if (guest) {
            // Nobody of the workspace becomes a guest of it, and an invitation
            // brings back nobody whom an administrator deactivated since. A
            // guest already, by another invitation, gets the projects.
            if (current && current.role !== PROJECT_GUEST) {
                throw new ConflictError(
                    'You already belong to this workspace in another role, so this guest invitation cannot be used.',
                    { reason: PROJECT_GUEST_INVITE_ACTIVE_MEMBER },
                );
            }
            if (current && current.status !== 'ACTIVE') {
                throw new ConflictError(
                    'Your access to this workspace was turned off, so this guest invitation cannot be used.',
                    { reason: PROJECT_GUEST_WAS_DEACTIVATED },
                );
            }
        } else if (current && current.role === CLIENT && current.status !== 'ACTIVE') {
            refuseClientMembershipMove(current.role);
        } else if (current && current.status !== 'ACTIVE') {
            refuseGuestMembershipMove(current.role);
        }
        // The invitation's projects, written once the membership they need stands,
        // in this transaction: with none left to open there is no membership either.
        const openProjects = async (): Promise<GuestSettled> => {
            if (!guest) return NOTHING_OPENED;
            const settled = await (await loadGuestInvites()).settle(tx, { id: invite.id, tenantId: invite.tenantId }, userId);
            if (settled.projectIds.length === 0) {
                throw new ConflictError(
                    'This invitation opens no project any more. Ask for a new one.',
                    { reason: PROJECT_GUEST_INVITE_OPENS_NOTHING },
                );
            }
            return settled;
        };
        if (current?.status === 'ACTIVE') {
            // The role stands, but the person has now accepted belonging here.
            if (acceptedAt && !current.acceptedAt) {
                await tx.tenantMembership.update({ where: { id: current.id }, data: { acceptedAt } });
            }
            const tenant = await tx.tenant.findUnique({
                where: { id: invite.tenantId },
                select: { slug: true },
            });
            if (!tenant) throw internal('Invariant: tenant disappeared mid-redemption');
            // The seats the invitation reserved still go to the person it was
            // for (P12.1c): the role stands, the seat is what was offered. A
            // confined member reaches no module and takes none; its
            // reservation lapses an hour after the invitation's acceptance.
            const seatsClaimed =
                isConfinedRole(current.role)
                    ? []
                    : await claimInviteSeatsInTx(tx, { inviteId: invite.id, userId });
            return {
                opened: await openProjects(),
                membershipId: current.id,
                tenantId: invite.tenantId,
                userId,
                role: current.role as Role,
                slug: tenant.slug,
                alreadyActive: true,
                grantId: null,
                seatsClaimed,
                cleared: [],
            };
        }

        // The upsert's update arm keeps an existing membership's custom role,
        // so an OWNER invite redeemed onto a membership carrying one would make
        // an OWNER with a custom role — which never exists (#3720). Refused,
        // not repaired: the custom role is a person's change. `createInviteToken`
        // refuses this up front; this is the backstop for a custom role assigned
        // after the invite went out, and for an invite row written around it.
        // The claim is already committed, so the invite stays burnt.
        //
        // The same backstop for the rule only an ADMIN membership carries a
        // custom role built on ADMIN or granting an admin-membership-only key
        // (owner decision, 2026-10-30): a membership that carried one as an
        // ADMIN is not reactivated under another role with it kept. Only what
        // the redemption ADDS is refused, so a legacy row is not trapped.
        if (invite.role !== 'ADMIN') {
            const existing = current;
            if (existing?.customRoleId && !mayCarryCustomRole(invite.role)) {
                throw new ConflictError(builtInScopeRoleMessage(invite.role, 'invite'), {
                    reason: BUILT_IN_SCOPE_REFUSAL,
                });
            }
            if (existing?.customRoleId) {
                await assertCustomRoleCarriageInTx(
                    tx,
                    invite.tenantId,
                    { role: invite.role, customRoleId: existing.customRoleId },
                    existing,
                    'invite',
                );
            }
        }

        // Somebody coming back holds what this invitation says. What was given
        // to the membership before it ended was cleared then; this clears a
        // grant that overtook the end, and before the write, because a confined
        // role may hold none of it.
        const cleared = current ? await clearStandingInTx(tx, { tenantId: invite.tenantId, userId }) : [];

        const membership = await tx.tenantMembership.upsert({
            where: {
                tenantId_userId: {
                    tenantId: invite.tenantId,
                    userId,
                },
            },
            create: {
                tenantId: invite.tenantId,
                userId,
                role: invite.role,
                // Set exactly when the role is CLIENT
                // (CHECK "TenantMembership_client_level_iff_client").
                clientLevel: client ? invite.clientLevel : null,
                status: 'ACTIVE',
                acceptedAt,
                invitedByUserId: invite.invitedById,
                invitedAt: new Date(),
            },
            update: {
                role: invite.role,
                clientLevel: client ? invite.clientLevel : null,
                status: 'ACTIVE',
                acceptedAt,
                deactivatedAt: null,
                invitedByUserId: invite.invitedById,
                invitedAt: new Date(),
            },
        });

        if (grantId) {
            // The grant moves from the invitation to the membership in the
            // same transaction as the membership itself (#6044). A grant left
            // on an earlier, inactive stint of this membership is replaced:
            // a membership holds at most one (unique).
            await tx.externalAuditorGrant.deleteMany({
                where: { tenantId: invite.tenantId, membershipId: membership.id },
            });
            await tx.externalAuditorGrant.update({
                where: { id: grantId },
                data: { membershipId: membership.id, inviteId: null },
            });
        }

        const tenant = await tx.tenant.findUnique({
            where: { id: invite.tenantId },
            select: { slug: true },
        });
        if (!tenant) throw internal('Invariant: tenant disappeared mid-redemption');

        // The seats the invitation reserved become the person's, now their
        // membership stands (P12.1c). A confined role's invitation reserves
        // none, and claims none.
        const seatsClaimed =
            externalAuditor || client || guest ? [] : await claimInviteSeatsInTx(tx, { inviteId: invite.id, userId });

        return {
            opened: await openProjects(),
            seatsClaimed,
            grantId,
            membershipId: membership.id,
            tenantId: invite.tenantId,
            userId,
            role: invite.role as Role,
            slug: tenant.slug,
            alreadyActive: false,
            cleared,
        };
    });

    await appendAuditEntry({
        tenantId: txResult.tenantId,
        userId: txResult.userId,
        actorType: 'USER',
        entity: 'TenantMembership',
        entityId: txResult.membershipId,
        action: 'MEMBER_INVITE_ACCEPTED',
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TenantMembership',
            operation: txResult.alreadyActive ? 'updated' : 'created',
            ...standingClearedDetails(txResult.cleared[0]),
            after: {
                status: 'ACTIVE',
                role: txResult.role,
                ...(txResult.grantId ? { externalAuditorGrantId: txResult.grantId } : {}),
                ...(txResult.seatsClaimed.length > 0 ? { seatsClaimed: txResult.seatsClaimed } : {}),
                // The projects by id, never by name: one may be private (8.4g).
                ...(guest ? { projects: [...txResult.opened.projectIds] } : {}),
            },
            summary: txResult.alreadyActive
                ? `Invite consumed; already an active ${txResult.role}, role unchanged (invite was for ${invite.role})`
                : `Accepted invite as ${txResult.role}`,
        },
    });

    await txResult.opened.afterCommit();

    recordInviteRedeemed({
        timeToAcceptMs: Date.now() - new Date(invite.createdAt).getTime(),
    });

    return {
        tenantId: txResult.tenantId,
        slug: txResult.slug,
        role: txResult.role,
    };
}

// ─── redeemPendingInvitesByEmail ─────────────────────────────────────

/**
 * Sign-in-time membership provisioning by VERIFIED-EMAIL match.
 *
 * The delivered-email link (redeemInvite) is only one way to consume an
 * invite. Email delivery is unreliable (SMTP drops, spam quarantine), so
 * an admin who "adds a member" and the invitee who simply signs in with
 * that same email should Just Work — the pending TenantInvite is the
 * standing authorisation; a verified-email login is proof of possession
 * of the address, exactly as the token URL is proof of possession of the
 * link. This is the same model Vanta / Linear / GitHub use.
 *
 * Security contract — this is NOT auto-join (GAP-01):
 *   - Only redeems invites that an admin EXPLICITLY created for this
 *     exact email + role (createInviteToken). No invite ⇒ no membership.
 *   - The CALLER (auth signIn callback) guarantees the email is verified
 *     by the OAuth IdP and rejects `email_verified === false`. Do NOT
 *     call this for the credentials provider, whose email is unverified.
 *   - Each invite is claimed atomically (updateMany with the same
 *     liveness predicates as redeemInvite) so a concurrent link-click +
 *     login can't double-redeem; the loser simply skips.
 *   - Idempotent: a user already ACTIVE for a tenant re-runs the upsert
 *     harmlessly (and only if a fresh pending invite exists for them).
 *   - An invitation the workspace's identity provider sent over SCIM is left
 *     for its link: no person here invited this address, so signing in is not
 *     read as an answer to it.
 *   - Signing in is not the person's own act of joining this workspace. It is
 *     recorded as one (`acceptedAt`) only for somebody who belongs to no
 *     other customer, for whom there is nothing else to reach.
 *
 * Redeems ALL pending invites for the email — a user invited to several
 * tenants gets every membership on first login. Best-effort per invite:
 * one failure logs (via the thrown error to the caller) without blocking
 * the rest — callers wrap in try/catch and never fail sign-in.
 *
 * @returns the list of memberships created/reactivated (may be empty).
 */
export async function redeemPendingInvitesByEmail(input: {
    userId: string;
    userEmail: string;
}): Promise<RedeemResult[]> {
    const normalizedEmail = input.userEmail.toLowerCase().trim();
    if (!normalizedEmail) return [];

    const now = new Date();
    const pending = await prisma.tenantInvite.findMany({
        where: {
            email: normalizedEmail,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
        },
        select: {
            id: true,
            tenantId: true,
            role: true,
            clientLevel: true,
            invitedById: true,
            createdAt: true,
        },
        // Bounded: an email realistically has a handful of pending
        // invites. Cap defensively so a pathological fan-out can't turn
        // one sign-in into an unbounded write loop.
        take: 50,
    });
    if (pending.length === 0) return [];
    await assertRedeemerExists(input.userId);

    // This user's existing memberships that carry a custom role, in the
    // tenants of the invites that could be refused for it. An invite there
    // into a role that carries none (OWNER, #3720), or into one that may not
    // carry THIS custom role when the old role could (owner decision,
    // 2026-10-30), would refuse in `finalizeInviteRedemption` AFTER its claim —
    // burning it and stopping the loop — so it is skipped before the claim
    // instead. One read for the whole batch, not one per invite. An ADMIN
    // invite is never refused for a custom role, so it reads nothing.
    const customRoleTenantIds = pending
        .filter(
            (invite) =>
                (isAssignableTenantRole(invite.role) || invite.role === EXTERNAL_AUDITOR || invite.role === CLIENT) &&
                invite.role !== 'ADMIN',
        )
        .map((invite) => invite.tenantId);
    const carriedByTenant = new Map(
        customRoleTenantIds.length === 0
            ? []
            : (
                  await prisma.tenantMembership.findMany({
                      where: {
                          userId: input.userId,
                          tenantId: { in: customRoleTenantIds },
                          customRoleId: { not: null },
                      },
                      select: {
                          tenantId: true,
                          role: true,
                          customRole: { select: { baseRole: true, permissionsJson: true } },
                      },
                      take: 50,
                  })
              ).map((m) => [m.tenantId, m] as const),
    );

    // An External auditor's invitation never lands on an ACTIVE member
    // (#6044): skipped before the claim, so it stays redeemable if the person
    // leaves, instead of being spent by a refusal that stops the loop.
    // A Client's invitation likewise (2c), and also when the person holds a
    // membership here in another role, ACTIVE or not; and a firm invitation
    // onto an inactive Client membership, which would refuse after its claim.
    const externalAuditorTenantIds = pending
        .filter(
            (invite) =>
                isAssignableTenantRole(invite.role) ||
                invite.role === EXTERNAL_AUDITOR ||
                invite.role === CLIENT ||
                invite.role === PROJECT_GUEST,
        )
        .map((invite) => invite.tenantId);
    const scopedMemberships =
        externalAuditorTenantIds.length === 0
            ? []
            : await prisma.tenantMembership.findMany({
                  where: { userId: input.userId, tenantId: { in: externalAuditorTenantIds } },
                  select: { tenantId: true, status: true, role: true },
                  take: 50,
              });
    const activeIn = new Set(scopedMemberships.filter((m) => m.status === 'ACTIVE').map((m) => m.tenantId));
    const roleIn = new Map(scopedMemberships.map((m) => [m.tenantId, m.role] as const));

    // The workspaces whose edition does not hold an invite's role (Infleqt
    // Audit 1c): an Editor or Reader invite written before the firm moved to
    // the audit edition. Read once, for every pending invite.
    const editionOf = await readTenantEditions(pending.map((invite) => invite.tenantId));

    const redeemed: RedeemResult[] = [];
    for (const invite of pending) {
        // Left unclaimed, like the skips below: it waits for its link.
        if (isTenantSystemUserId(invite.invitedById)) continue;
        // An invite the workspace's edition cannot honour is not burnt at
        // sign-in.
        if (!editionAdmitsTenantRole(editionOf.get(invite.tenantId) ?? 'AUDIT', invite.role)) continue;
        if (invite.role === EXTERNAL_AUDITOR && activeIn.has(invite.tenantId)) continue;
        if (invite.role === CLIENT) {
            if (editionOf.get(invite.tenantId) !== 'AUDIT') continue;
            if (activeIn.has(invite.tenantId)) continue;
            const held = roleIn.get(invite.tenantId);
            if (held && held !== CLIENT) continue;
        } else if (invite.role === PROJECT_GUEST) {
            // A guest's (8.4g), by the redemption's own questions, asked before the
            // claim: it stays open for the day its projects can be opened again.
            const held = roleIn.get(invite.tenantId);
            if (held && (held !== PROJECT_GUEST || !activeIn.has(invite.tenantId))) continue;
            // guardrail-allow: n+1 — one short read for each guest invitation of one address, asked once at a sign-in.
            if ((await (await loadGuestInvites()).opens(invite)).length === 0) continue;
        } else if ((roleIn.get(invite.tenantId) === CLIENT || roleIn.get(invite.tenantId) === 'PROJECT_GUEST') && !activeIn.has(invite.tenantId)) {
            continue;
        }
        // Skipped BEFORE the claim, so it neither burns the invite nor stops
        // the loop: a role no invite may write (AI_ADMIN, #3699) materialises
        // no membership, and the invite is left unclaimed.
        if (
            !isAssignableTenantRole(invite.role) &&
            invite.role !== EXTERNAL_AUDITOR &&
            invite.role !== CLIENT &&
            invite.role !== PROJECT_GUEST
        ) {
            continue;
        }
        // Likewise an OWNER invite onto a membership carrying a custom role
        // (#3720), and an invite whose role may not carry the custom role
        // the membership carries when its old role could (2026-10-30): left
        // unclaimed, and redeemable once the custom role is changed.
        const carried = carriedByTenant.get(invite.tenantId);
        if (carried) {
            if (!mayCarryCustomRole(invite.role)) continue;
            const refusal = customRoleCarriageRefusal(
                { membershipRole: invite.role, customRole: carried.customRole },
                { membershipRole: carried.role, customRole: carried.customRole },
            );
            if (refusal) continue;
        }

        // Atomic claim by id — the winner sets acceptedAt; a racing
        // token-URL redemption of the same invite makes this count=0.
        const claim = await prisma.tenantInvite.updateMany({
            where: {
                id: invite.id,
                acceptedAt: null,
                revokedAt: null,
                expiresAt: { gt: new Date() },
            },
            data: { acceptedAt: new Date() },
        });
        if (claim.count !== 1) continue;

        const elsewhere = await belongingToAnotherCustomer(invite.tenantId, [input.userId]);
        redeemed.push(
            await finalizeInviteRedemption(invite, input.userId, { joinedByOwnAct: !elsewhere.has(input.userId) }),
        );
    }

    return redeemed;
}

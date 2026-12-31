/**
 * Epic D — Org invitation lifecycle.
 *
 * Mirrors `tenant-invites.ts` at the org layer. Every new
 * OrgMembership row that comes from invitation flow is:
 *   - email-bound (the redeemer's session email must match)
 *   - time-limited (7-day TTL by default)
 *   - atomically consumed (one redemption per token)
 *   - audit-chained (OrgAuditLog rows for create / redeem / revoke)
 *
 * Canonical lifecycle:
 *   1. ORG_ADMIN calls `createOrgInviteToken` → OrgInvite row + url.
 *   2. The url (/invite/org/<token>) is shared out-of-band with the invitee.
 *   3. Invitee loads the page → `previewOrgInviteByToken` (no side effects).
 *   4. Invitee signs in → `redeemOrgInvite` is called from the auth
 *      callback → OrgMembership created. If role=ORG_ADMIN, the
 *      provisioning fan-out fires (mirroring addOrgMember semantics).
 *   5. Admin may call `revokeOrgInvite` at any time before step 4.
 *
 * Org-layer note: this module operates on `OrgContext` (not
 * `RequestContext`) and against the global `prisma` client because
 * org-scoped tables (Organization, OrgMembership, OrgInvite) live
 * OUTSIDE the per-tenant RLS perimeter (org_isolation policy is
 * keyed on app.user_id, not app.tenant_id).
 *
 * @module usecases/org-invites
 */
import { coerceEdition, type ProductEdition } from '@/lib/edition/edition';
import type { OrgRole, Prisma } from '@prisma/client';
import { OrgAuditAction } from '@prisma/client';
import type { OrgContext } from '@/app-layer/types';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { hashInviteToken, mintInviteToken } from '@/lib/auth/invite-token';
import { assertRedeemerExists } from '@/lib/auth/invite-redeemer';
import { appendOrgAuditEntry } from '@/lib/audit/org-audit-writer';
import { isOrgAdminTier } from '@/lib/org-roles';
import { lockOrgMembership } from './org-membership-lock';
import { provisionOrgAdminToTenants, type ProvisionResult } from './org-provisioning';
import type { InviteRefusal } from '@/lib/invite-refusals';
import {
    badRequest,
    forbidden,
    gone,
    internal,
    notFound,
} from '@/lib/errors/types';

// ─── Constants ──────────────────────────────────────────────────────

/**
 * Invite token time-to-live. 7 days — short enough to limit exposure
 * from a leaked link, long enough for a recipient who checks email
 * weekly. Mirrors TenantInvite TTL.
 */
const ORG_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Every field of an organization's invitation but its token's hash: what a
 * write and the listing select, so nothing the link could be made from or
 * matched against leaves the usecase in a row.
 */
const ORG_INVITE_SELECT = {
    id: true,
    organizationId: true,
    email: true,
    role: true,
    invitedById: true,
    expiresAt: true,
    acceptedAt: true,
    revokedAt: true,
    createdAt: true,
    updatedAt: true,
} as const satisfies Prisma.OrgInviteSelect;

export type OrgInviteRecord = Prisma.OrgInviteGetPayload<{ select: typeof ORG_INVITE_SELECT }>;

export interface CreateOrgInviteResult {
    invite: OrgInviteRecord;
    /**
     * The invitation's link, relative. It is given here once: the database
     * keeps only the token's hash, so showing or sending the link again means
     * inviting the address again, which makes a new one.
     */
    url: string;
}

export interface OrgInvitePreview {
    organizationName: string;
    organizationSlug: string;
    role: OrgRole;
    /** The organization's product edition, for the role's name (Infleqt Audit 1c). */
    edition: ProductEdition;
    expiresAt: Date;
    /** True iff the signed-in user's email matches the invite email. */
    matchesSession: boolean;
}

export interface RedeemOrgInviteResult {
    organizationId: string;
    organizationSlug: string;
    role: OrgRole;
    /** Provisioning fan-out result, populated only when role === ORG_ADMIN. */
    provision?: ProvisionResult;
}

// ─── createOrgInviteToken ───────────────────────────────────────────

/**
 * Mint a new OrgInvite row and return the invite + a relative URL.
 *
 * Security invariants:
 *   - Caller must hold canManageMembers (asserted here AND at the route).
 *   - Rejects if email already has an org membership.
 *   - Upserts on (organizationId, email) refreshing token + expiry +
 *     clearing acceptedAt/revokedAt — so re-inviting after expiry or
 *     revocation works without manual cleanup.
 *
 * @returns invite row + relative URL (caller prepends origin for email).
 */
export async function createOrgInviteToken(
    ctx: OrgContext,
    input: { email: string; role: OrgRole },
): Promise<CreateOrgInviteResult> {
    assertCanManageOrgInvites(ctx);
    const normalizedEmail = input.email.toLowerCase().trim();
    if (!normalizedEmail) throw badRequest('email is required');
    if (input.role !== 'ORG_ADMIN' && input.role !== 'ORG_READER') {
        throw badRequest(
            `Invalid role '${String(input.role)}' — must be ORG_ADMIN or ORG_READER`,
        );
    }

    const { token, tokenHash } = mintInviteToken();
    const expiresAt = new Date(Date.now() + ORG_INVITE_TTL_MS);

    // Guard: reject if the user already has an OrgMembership.
    const existingUser = await prisma.user.findUnique({
        where: { emailHash: hashForLookup(normalizedEmail) },
        select: { id: true },
    });
    if (existingUser) {
        const existing = await prisma.orgMembership.findUnique({
            where: {
                organizationId_userId: {
                    organizationId: ctx.organizationId,
                    userId: existingUser.id,
                },
            },
            select: { role: true },
        });
        if (existing) {
            throw badRequest(
                `User is already a member of this organization (role=${existing.role})`,
            );
        }
    }

    const invite = await prisma.$transaction(async (tx) => {
        // The invitation ends with its sender's administration
        // (`revokeSentOrgInvitesInTx`): whoever is taking that away is waited
        // for, or waits for this and finds the invitation.
        const sender = await lockOrgMembership(tx, ctx.organizationId, ctx.userId);
        if (!sender || !isOrgAdminTier(sender.role)) throw maySendNoInvites();
        return tx.orgInvite.upsert({
            where: {
                organizationId_email: {
                    organizationId: ctx.organizationId,
                    email: normalizedEmail,
                },
            },
            create: {
                organizationId: ctx.organizationId,
                email: normalizedEmail,
                role: input.role,
                tokenHash,
                invitedById: ctx.userId,
                expiresAt,
            },
            update: {
                role: input.role,
                tokenHash,
                invitedById: ctx.userId,
                expiresAt,
                acceptedAt: null,
                revokedAt: null,
            },
            select: ORG_INVITE_SELECT,
        });
    });

    // Best-effort audit. Mirrors emitOrgAudit in org-members.ts —
    // privilege change is durable in the DB, audit failure shouldn't
    // fail the user-facing operation.
    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: OrgAuditAction.ORG_INVITE_CREATED,
            targetUserId: existingUser?.id ?? null,
            // The invite by id, never its address (#5950, owner decision
            // 2026-11-25). The invitee may have no account yet; the org audit
            // page resolves `inviteId` to the address while the invite exists.
            detailsJson: {
                inviteId: invite.id,
                role: input.role,
                expiresAt: expiresAt.toISOString(),
            },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('org-invites.audit_emit_failed', {
            component: 'org-invites',
            organizationId: ctx.organizationId,
            inviteId: invite.id,
            action: 'ORG_INVITE_CREATED',
            error: err instanceof Error ? err.message : String(err),
        });
    }

    return { invite, url: `/invite/org/${token}` };
}

// ─── revokeOrgInvite ────────────────────────────────────────────────

/**
 * Revoking an invite requires `canManageMembers`.
 *
 * ADDED alongside the route gate, not moved from it: the check lived only at
 * the route, so a non-HTTP caller reached this usecase with none at all.
 *
 * BOTH create and revoke, as of the privileged-mutation pass. It was
 * revoke-only when it landed with the destructive-routes diff; minting an
 * invite grants org access, so leaving it route-gated only meant a refused
 * attempt to invite an ORG_ADMIN recorded nothing.
 */
function assertCanManageOrgInvites(ctx: OrgContext): void {
    if (!ctx.permissions.canManageMembers) throw maySendNoInvites();
}
const maySendNoInvites = () => forbidden('You do not have permission to manage invites for this organization');

/**
 * Revoke a pending invite by setting `revokedAt`. The row stays in
 * the DB so admins (and the audit ledger) can see the revocation
 * history. 404 if already accepted/revoked.
 */
export async function revokeOrgInvite(
    ctx: OrgContext,
    input: { inviteId: string },
): Promise<void> {
    assertCanManageOrgInvites(ctx);
    const invite = await prisma.orgInvite.findFirst({
        where: {
            id: input.inviteId,
            organizationId: ctx.organizationId,
            acceptedAt: null,
            revokedAt: null,
        },
    });
    if (!invite) {
        throw notFound('Invite not found or already accepted/revoked.');
    }

    await prisma.orgInvite.update({
        where: { id: input.inviteId },
        data: { revokedAt: new Date() },
    });

    try {
        await appendOrgAuditEntry({
            organizationId: ctx.organizationId,
            actorUserId: ctx.userId,
            actorType: 'USER',
            action: OrgAuditAction.ORG_INVITE_REVOKED,
            targetUserId: null,
            // By id, never the address (#5950).
            detailsJson: {
                inviteId: invite.id,
                role: invite.role,
            },
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.warn('org-invites.audit_emit_failed', {
            component: 'org-invites',
            organizationId: ctx.organizationId,
            inviteId: invite.id,
            action: 'ORG_INVITE_REVOKED',
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * Revoke the pending invitation to an audit firm addressed to somebody who
 * leaves it: a person invited and then added directly still holds the link,
 * and it would make them a member again, with every client as a manager. In
 * the removal's transaction; the caller audits it.
 */
export async function withdrawLeaverOrgInvitesInTx(
    db: Pick<Prisma.TransactionClient, 'user' | 'orgInvite'>,
    organizationId: string,
    userId: string,
): Promise<Array<{ id: string; role: OrgRole }>> {
    const person = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!person?.email) return [];
    return db.orgInvite.updateManyAndReturn({
        where: {
            organizationId,
            email: person.email.toLowerCase().trim(),
            acceptedAt: null,
            revokedAt: null,
        },
        data: { revokedAt: new Date() },
        select: { id: true, role: true },
    });
}

const sentWhere = (organizationId: string, userId: string, now: Date) =>
    ({ organizationId, invitedById: userId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } }) satisfies Prisma.OrgInviteWhereInput;

/** How many open invitations to the organization a person sent: what losing its administration ends. */
export const countSentOrgInvites = (db: Pick<Prisma.TransactionClient, 'orgInvite'>, organizationId: string, userId: string): Promise<number> =>
    db.orgInvite.count({ where: sentWhere(organizationId, userId, new Date()) });

/**
 * Revoke the open invitations a person SENT, when they leave the organization
 * or its administration, in both products. An invitation to an administrator
 * opens every workspace to whoever holds it, so one the leaver sent to an
 * address of their own is the way back in. In the act's transaction, under the
 * sender's locked membership; the caller audits each. One a colleague sent
 * again is the colleague's.
 */
export async function revokeSentOrgInvitesInTx(
    db: Pick<Prisma.TransactionClient, 'orgInvite'>,
    organizationId: string,
    userId: string,
): Promise<Array<{ id: string; role: OrgRole }>> {
    const now = new Date();
    return db.orgInvite.updateManyAndReturn({ where: sentWhere(organizationId, userId, now), data: { revokedAt: now }, select: { id: true, role: true } });
}

// ─── listPendingOrgInvites ──────────────────────────────────────────

/**
 * Pending (non-expired, non-revoked, non-accepted) invites for the
 * org. Used by the members-page Pending Invites section, which sends the rows
 * to the browser: no link, and nothing one could be made from.
 */
export async function listPendingOrgInvites(ctx: OrgContext) {
    return prisma.orgInvite.findMany({
        where: {
            organizationId: ctx.organizationId,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        select: {
            ...ORG_INVITE_SELECT,
            invitedBy: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
    });
}

// ─── previewOrgInviteByToken ────────────────────────────────────────

/**
 * Side-effect-free preview of an invite by raw token. Returns null
 * for any non-redeemable state (expired / revoked / accepted /
 * not-found) so the caller surfaces a single 410 Gone shape and
 * never leaks which specific failure mode occurred.
 *
 * @param token         The raw base64url invite token from the URL.
 * @param sessionEmail  Email of the currently signed-in user, or null.
 */
export async function previewOrgInviteByToken(
    token: string,
    sessionEmail: string | null,
): Promise<OrgInvitePreview | null> {
    const invite = await prisma.orgInvite.findUnique({
        where: { tokenHash: hashInviteToken(token) },
        include: {
            organization: { select: { name: true, slug: true, productEdition: true } },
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
        organizationName: invite.organization.name,
        organizationSlug: invite.organization.slug,
        role: invite.role,
        edition: coerceEdition(invite.organization.productEdition),
        expiresAt: invite.expiresAt,
        matchesSession,
    };
}

// ─── redeemOrgInvite ────────────────────────────────────────────────

/**
 * Atomically consume an invite and create (or upgrade) the org
 * membership. Mirrors `redeemInvite` in tenant-invites.ts:
 *
 *   - Step 1 commits a standalone `updateMany` test-and-set so the
 *     burn (acceptedAt = now) is durable EVEN IF Step 3 throws
 *     (email-mismatch). A leaked token cannot be recycled.
 *   - Step 3 enforces email-binding (case-insensitive). Mismatch →
 *     403 + token already burnt.
 *   - Step 4 upserts the OrgMembership inside a `$transaction` so
 *     that the membership creation + slug fetch are consistent.
 *   - Step 5 (post-commit) emits the ORG_INVITE_REDEEMED + (if
 *     ORG_ADMIN) ORG_MEMBER_ADDED + ORG_ADMIN_PROVISIONED_TO_TENANTS
 *     audit rows. `appendOrgAuditEntry` opens its own
 *     advisory-locked transaction and MUST run outside the parent.
 *   - Step 6 (post-commit) fires the provisioning fan-out for
 *     ORG_ADMIN, mirroring the post-commit semantics in
 *     `addOrgMember`. The membership is durable; provisioning is a
 *     downstream effect.
 *
 * @param input.token      Raw token from the URL.
 * @param input.userId     The signed-in user's ID.
 * @param input.userEmail  The signed-in user's email.
 * @param input.requestId  Request correlation id (for audit rows).
 */
export async function redeemOrgInvite(input: {
    token: string;
    userId: string;
    userEmail: string;
    requestId?: string;
}): Promise<RedeemOrgInviteResult> {
    await assertRedeemerExists(input.userId);
    const tokenHash = hashInviteToken(input.token);

    // Step 1 — atomic claim, standalone commit.
    const claim = await prisma.orgInvite.updateMany({
        where: {
            tokenHash,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
    });

    if (claim.count !== 1) {
        // Look up why for a precise error response. Anti-enumeration:
        // we still surface a 410 (or 404) — same response shape across
        // all "not redeemable" states; callers don't get to distinguish.
        const inv = await prisma.orgInvite.findUnique({
            where: { tokenHash },
            select: { acceptedAt: true, revokedAt: true, expiresAt: true },
        });
        // Each refusal names its reason (#4853), so the invite page answers in
        // the person's language from `invite.orgRefused.<reason>` rather than
        // printing this English message.
        if (!inv) throw notFound('Invite not found', { reason: 'INVITE_NOT_FOUND' satisfies InviteRefusal });
        if (inv.revokedAt) throw gone('Invite has been revoked', { reason: 'INVITE_REVOKED' satisfies InviteRefusal });
        if (inv.expiresAt < new Date()) throw gone('Invite has expired', { reason: 'INVITE_EXPIRED' satisfies InviteRefusal });
        if (inv.acceptedAt) {
            throw gone('Invite has already been redeemed', { reason: 'INVITE_ALREADY_REDEEMED' satisfies InviteRefusal });
        }
        throw internal('Invite redemption race condition');
    }

    // Step 2 — re-fetch for the fields we need downstream.
    const invite = await prisma.orgInvite.findUnique({
        where: { tokenHash },
        select: {
            id: true,
            organizationId: true,
            email: true,
            role: true,
            invitedById: true,
        },
    });
    if (!invite) throw internal('Invariant: invite disappeared mid-redemption');

    // Step 3 — email binding. Token already burnt; mismatch ⇒ 403.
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

    // Step 4 — membership create (never update) + slug fetch in one
    // transaction.
    //
    // An invite ADDS a member; it never changes one (#5147). This was an
    // upsert whose update branch wrote the invite's role over an existing
    // membership, so redeeming an ORG_READER invite demoted an owner — around
    // the owner rule, the last-administrator guard and the audited role
    // change. An existing member keeps their role; changing it is
    // `changeOrgMemberRole`'s job, which asks all three.
    //
    // It does record that they joined. Somebody an administrator added
    // directly has not said so until now, neither for the organization nor
    // for the workspaces that came with it.
    const txResult = await prisma.$transaction(async (tx) => {
        const key = {
            organizationId_userId: {
                organizationId: invite.organizationId,
                userId: input.userId,
            },
        };
        const existing = await tx.orgMembership.findUnique({
            where: key,
            select: { id: true, role: true, acceptedAt: true },
        });
        const acceptedAt = new Date();
        const membership =
            existing ??
            (await tx.orgMembership.create({
                data: {
                    organizationId: invite.organizationId,
                    userId: input.userId,
                    role: invite.role,
                    acceptedAt,
                },
                select: { id: true, role: true },
            }));
        if (existing && !existing.acceptedAt) {
            await tx.orgMembership.update({ where: { id: existing.id }, data: { acceptedAt } });
            await tx.tenantMembership.updateMany({
                where: {
                    userId: input.userId,
                    provisionedByOrgId: invite.organizationId,
                    acceptedAt: null,
                },
                data: { acceptedAt },
            });
        }

        const org = await tx.organization.findUnique({
            where: { id: invite.organizationId },
            select: { slug: true },
        });
        if (!org) throw internal('Invariant: organization disappeared mid-redemption');

        return {
            membershipId: membership.id,
            organizationId: invite.organizationId,
            userId: input.userId,
            role: membership.role,
            invitedRole: invite.role,
            alreadyMember: existing !== null,
            slug: org.slug,
            inviteId: invite.id,
        };
    });

    // Step 5 — provisioning fan-out for ORG_ADMIN. Same post-commit
    // semantics as addOrgMember: provision first, then audit.
    // Only a membership this redemption CREATED is provisioned: an existing
    // member was provisioned when they joined, and their role did not change.
    let provision: ProvisionResult | undefined;
    if (!txResult.alreadyMember && txResult.role === 'ORG_ADMIN') {
        provision = await provisionOrgAdminToTenants(
            txResult.organizationId,
            txResult.userId,
        );
    }

    // Step 6 — audit. Three rows:
    //   1. ORG_INVITE_REDEEMED (the invite consumption itself)
    //   2. ORG_MEMBER_ADDED    (the new membership)
    //   3. ORG_ADMIN_PROVISIONED_TO_TENANTS (if fan-out fired)
    // Each is best-effort; a failure is logged but doesn't undo the
    // membership.
    await safeOrgAudit({
        organizationId: txResult.organizationId,
        actorUserId: input.userId,
        action: OrgAuditAction.ORG_INVITE_REDEEMED,
        targetUserId: input.userId,
        detailsJson: {
            inviteId: txResult.inviteId,
            role: txResult.role,
            membershipId: txResult.membershipId,
            // Said, not hidden: an invite whose role was NOT applied because
            // the person already held a membership.
            ...(txResult.alreadyMember
                ? { alreadyMember: true, invitedRole: txResult.invitedRole }
                : {}),
        },
        requestId: input.requestId,
    });
    if (!txResult.alreadyMember) {
        await safeOrgAudit({
            organizationId: txResult.organizationId,
            actorUserId: input.userId,
            action: OrgAuditAction.ORG_MEMBER_ADDED,
            targetUserId: input.userId,
            detailsJson: {
                role: txResult.role,
                via: 'invite_redemption',
                inviteId: txResult.inviteId,
                provisionedTenantCount: provision?.created ?? 0,
            },
            requestId: input.requestId,
        });
    }
    if (provision && provision.created > 0) {
        await safeOrgAudit({
            organizationId: txResult.organizationId,
            actorUserId: input.userId,
            action: OrgAuditAction.ORG_ADMIN_PROVISIONED_TO_TENANTS,
            targetUserId: input.userId,
            detailsJson: {
                trigger: 'invite_redemption',
                tenantCount: provision.created,
                tenantIds: provision.tenantIds,
                role: 'ADMIN',
            },
            requestId: input.requestId,
        });
    }

    return {
        organizationId: txResult.organizationId,
        organizationSlug: txResult.slug,
        role: txResult.role,
        provision,
    };
}

// ─── safeOrgAudit (internal) ────────────────────────────────────────

async function safeOrgAudit(args: {
    organizationId: string;
    actorUserId: string | null;
    action: OrgAuditAction;
    targetUserId: string | null;
    detailsJson: Record<string, unknown>;
    requestId?: string;
}): Promise<void> {
    try {
        await appendOrgAuditEntry({
            organizationId: args.organizationId,
            actorUserId: args.actorUserId,
            actorType: 'USER',
            action: args.action,
            targetUserId: args.targetUserId,
            detailsJson: args.detailsJson,
            requestId: args.requestId ?? null,
        });
    } catch (err) {
        logger.warn('org-invites.audit_emit_failed', {
            component: 'org-invites',
            organizationId: args.organizationId,
            action: args.action,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

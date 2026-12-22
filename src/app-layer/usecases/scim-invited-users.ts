/**
 * SCIM users who have an account of their own and have not joined yet.
 *
 * A workspace's identity provider can name any address. Where the address
 * belongs to somebody with an Inflect account and no tie to this workspace,
 * SCIM does not make them a member: it invites them, and they join by
 * accepting. The invitation (`TenantInvite`, marked `scimProvisionedAt`) is
 * the SCIM resource, so the identity provider gets an id at once and keeps
 * it for the person afterwards:
 *
 *   - while they have not joined, the resource says `active: false`, and is
 *     built from the invitation and what the caller sent in this request.
 *     Nothing in it comes from the account the address belongs to;
 *   - `active: true` (POST, PUT, PATCH) asks them again when no invitation is
 *     in force; `active: false` and DELETE withdraw the one that is;
 *   - once they join, the same id answers for the membership.
 *
 * `usecases/scim-users.ts` decides who comes here; the invitation writes are
 * in `usecases/tenant-invites.ts` with every other one.
 */
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { hashEmailForLog } from '@/lib/auth/security-events';
import { hashForLookup } from '@/lib/security/encryption';
import { SCIM_REINVITE_LIMIT, checkRateLimit } from '@/lib/security/rate-limit';
import { sendInviteEmail } from '@/lib/email/invite-email';
import { ScimAuthError, ScimForbiddenError, type ScimContext } from '@/lib/scim/auth';
import { scimRoleForEdition } from '@/lib/scim/edition-role';
import {
    SCIM_DEFAULT_ROLE,
    isScimAssignableRole,
    isScimStatusProtectedRole,
    type ScimAssignableRole,
} from '@/lib/scim/roles';
import { SCIM_SCHEMAS, type ScimUser } from '@/lib/scim/types';
import { emitScimAudit } from '../events/scim-audit';
import {
    SCIM_INVITE_SELECT,
    inviteThroughScim,
    isPendingInvite,
    setScimInviteRole,
    withdrawScimInvite,
    type ScimInvite,
} from './tenant-invites';

// ─── The resource ────────────────────────────────────────────────────

/** A person who has not joined, as a SCIM User. `name` is what this request sent. */
export function toInvitedScimUser(invite: ScimInvite, baseUrl: string, name?: string): ScimUser {
    const parts = name?.split(' ') ?? [];
    return {
        schemas: [SCIM_SCHEMAS.User],
        id: invite.id,
        userName: invite.email,
        ...(name
            ? {
                  name: {
                      formatted: name,
                      givenName: parts[0] || undefined,
                      familyName: parts.slice(1).join(' ') || undefined,
                  },
              }
            : {}),
        displayName: name || invite.email,
        emails: [{ value: invite.email, type: 'work', primary: true }],
        active: false,
        meta: {
            resourceType: 'User',
            created: invite.createdAt.toISOString(),
            lastModified: invite.updatedAt.toISOString(),
            location: `${baseUrl}/api/scim/v2/Users/${invite.id}`,
        },
    };
}

// ─── Reads ───────────────────────────────────────────────────────────

/** The invitation SCIM knows this id by, if it is one. */
export async function findScimInviteById(tenantId: string, id: string): Promise<ScimInvite | null> {
    return prisma.tenantInvite.findFirst({
        where: { id, tenantId, scimProvisionedAt: { not: null } },
        select: SCIM_INVITE_SELECT,
    });
}

/** A member's SCIM resource id: their invitation's, when SCIM invited them, else their user id. */
export async function scimResourceIdOf(tenantId: string, user: { id: string; email: string }): Promise<string> {
    const invite = await prisma.tenantInvite.findFirst({
        where: { tenantId, email: user.email.toLowerCase(), scimProvisionedAt: { not: null } },
        select: { id: true },
    });
    return invite?.id ?? user.id;
}

/**
 * The people SCIM invited, for a listing: who among them has joined, by user
 * id, and the resources of those who have not. One address when `email` is
 * given, every one otherwise.
 */
export async function readScimInvitedPeople(
    tenantId: string,
    baseUrl: string,
    email?: string,
): Promise<{ resourceIdByUserId: ReadonlyMap<string, string>; notJoined: ScimUser[] }> {
    const where: Prisma.TenantInviteWhereInput = { tenantId, scimProvisionedAt: { not: null } };
    if (email !== undefined) where.email = email;
    const invites = await prisma.tenantInvite.findMany({
        where,
        select: SCIM_INVITE_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (invites.length === 0) return { resourceIdByUserId: new Map(), notJoined: [] };

    // The address is encrypted on the account, so the two meet on its hash.
    const byHash = new Map(invites.map((invite) => [hashForLookup(invite.email), invite] as const));
    const joined = await prisma.user.findMany({
        where: { emailHash: { in: [...byHash.keys()] }, tenantMemberships: { some: { tenantId } } },
        select: { id: true, emailHash: true },
    });
    const resourceIdByUserId = new Map<string, string>();
    for (const user of joined) {
        const invite = user.emailHash ? byHash.get(user.emailHash) : undefined;
        if (!invite || !user.emailHash) continue;
        resourceIdByUserId.set(user.id, invite.id);
        byHash.delete(user.emailHash);
    }
    return {
        resourceIdByUserId,
        notJoined: [...byHash.values()].map((invite) => toInvitedScimUser(invite, baseUrl)),
    };
}

// ─── Inviting ────────────────────────────────────────────────────────

/**
 * Track the address and, when `invite` is true and none is in force, invite
 * the person. Bounded per address, so a client that withdraws and asks again
 * in a loop does not fill somebody's mailbox.
 */
async function ask(
    ctx: ScimContext,
    input: { email: string; role: ScimAssignableRole; invite: boolean; inForce: boolean },
    baseUrl: string,
): Promise<{ invite: ScimInvite; known: boolean }> {
    if (input.invite && !input.inForce) {
        const key = `scim-invite:${ctx.tenantId}:${hashForLookup(input.email)}`;
        if (!checkRateLimit(key, SCIM_REINVITE_LIMIT).allowed) {
            throw new ScimAuthError('This address was invited too many times today; try again later', 429);
        }
    }
    const { invite, url, known } = await inviteThroughScim({
        tenantId: ctx.tenantId,
        email: input.email,
        role: input.role,
        invite: input.invite,
        now: new Date(),
    });
    if (url) {
        const tenant = await prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { slug: true } });
        await sendInviteEmail({
            to: invite.email,
            acceptUrl: baseUrl + url,
            kind: 'workspace',
            spaceName: tenant?.slug ?? 'your workspace',
            role: invite.role,
            roleLabel: invite.role,
            tenantId: ctx.tenantId,
            expiresAt: invite.expiresAt,
        });
        await emitScimAudit(
            ctx.tenantId,
            'SCIM_USER_INVITED',
            invite.id,
            { role: invite.role, again: known, tokenLabel: ctx.tokenLabel },
            'TenantInvite',
        );
        logger.info('SCIM invited a person who has an account', {
            component: 'scim', tenantId: ctx.tenantId, identifierHash: hashEmailForLog(invite.email),
        });
    }
    return { invite, known };
}

/**
 * `POST /Users` for a person with an account, no membership here and no tie
 * to this workspace. Repeating it changes nothing while an invitation is in
 * force.
 */
export async function inviteScimUser(
    ctx: ScimContext,
    input: { email: string; role: ScimAssignableRole; active: boolean; name?: string },
    baseUrl: string,
): Promise<{ user: ScimUser; created: boolean }> {
    const prior = await prisma.tenantInvite.findUnique({
        where: { tenantId_email: { tenantId: ctx.tenantId, email: input.email } },
        select: { acceptedAt: true, revokedAt: true, expiresAt: true },
    });
    const { invite, known } = await ask(
        ctx,
        {
            email: input.email,
            role: input.role,
            invite: input.active,
            inForce: prior !== null && isPendingInvite(prior, new Date()),
        },
        baseUrl,
    );
    return { user: toInvitedScimUser(invite, baseUrl, input.name), created: !known };
}

// ─── Changing and withdrawing ────────────────────────────────────────

/**
 * Withdraw the invitation. Refused for one an administrator sent for a role
 * SCIM may not switch off, exactly as such a membership is.
 */
export async function withdrawScimUser(ctx: ScimContext, invite: ScimInvite, operation: string): Promise<void> {
    const now = new Date();
    if (!isPendingInvite(invite, now)) return;
    if (isScimStatusProtectedRole(invite.role)) {
        logger.warn('SCIM withdrawal refused against a protected invitation', {
            component: 'scim', operation, inviteId: invite.id, tenantId: ctx.tenantId, role: invite.role,
        });
        throw new ScimForbiddenError(
            `SCIM cannot withdraw an invitation to join as ${invite.role}; revoke it in the admin UI`,
        );
    }
    if (!(await withdrawScimInvite(ctx.tenantId, invite.id, now))) {
        // Accepted or revoked since it was read. A 204 here could tell the
        // identity provider that somebody who has just joined was removed.
        throw new ScimAuthError('The user changed while this request ran; send it again', 409);
    }
    await emitScimAudit(
        ctx.tenantId,
        'SCIM_USER_INVITE_WITHDRAWN',
        invite.id,
        { method: operation, role: invite.role, tokenLabel: ctx.tokenLabel },
        'TenantInvite',
    );
}

/**
 * PATCH or PUT on a person who has not joined. It never makes them a member:
 * the role waits on the invitation, and a name is answered back and not kept,
 * because there is no account of this workspace's to keep it on.
 */
export async function changeInvitedScimUser(
    ctx: ScimContext,
    invite: ScimInvite,
    change: { active?: boolean; role?: ScimAssignableRole; name?: string; operation: string },
    baseUrl: string,
): Promise<ScimUser> {
    if (change.active === false) {
        await withdrawScimUser(ctx, invite, change.operation);
    } else if (change.active === true && !isPendingInvite(invite, new Date())) {
        const kept = isScimAssignableRole(invite.role) ? invite.role : SCIM_DEFAULT_ROLE;
        const role = change.role ?? (await scimRoleForEdition(ctx.tenantId, kept));
        await ask(ctx, { email: invite.email, role, invite: true, inForce: false }, baseUrl);
    } else if (change.role && change.role !== invite.role) {
        if (await setScimInviteRole(ctx.tenantId, invite.id, change.role, new Date())) {
            await emitScimAudit(
                ctx.tenantId,
                'SCIM_USER_UPDATED',
                invite.id,
                { changes: [`role=${change.role}`], previousRole: invite.role, tokenLabel: ctx.tokenLabel },
                'TenantInvite',
            );
        }
    }
    const current = (await findScimInviteById(ctx.tenantId, invite.id)) ?? invite;
    return toInvitedScimUser(current, baseUrl, change.name);
}

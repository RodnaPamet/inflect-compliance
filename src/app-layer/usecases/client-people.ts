/**
 * The Client people section of a client workspace's Members page (Infleqt
 * Audit 2c, #6233): the people at the audited company, their levels, and the
 * invitations still waiting.
 *
 * Rules, each easy to undo:
 *   - Every verb takes `admin.members` (the route's literal key; the usecase
 *     asks the coarse admin floor, as the members page does): a partner or a
 *     manager of the firm (owner decision 48).
 *   - Every verb refuses a workspace outside the audit edition
 *     (`NOT_IN_EDITION`): `editionAdmitsTenantRole` admits every role in the
 *     whole product, so the edition is asked here by name, never through it.
 *   - The invitation is written by `writeClientInviteInTx`, the ONE writer of
 *     the role (`tests/unit/client-role-writers.test.ts`), with the level it
 *     carries to the membership. Somebody who belongs to the workspace in
 *     another role is refused (owner decision 51).
 *   - A Client's level is changed in place, audited before and after
 *     (`CLIENT_LEVEL_CHANGED`, owner decision 49). Only a CLIENT membership
 *     has a level; the role never changes here.
 *   - An audit row names a person by id, never by address (#5950).
 *
 * @module usecases/client-people
 */
import type { MembershipStatus, TenantInvite } from '@prisma/client';
import type { RequestContext } from '../types';
import { assertCanManageMembers } from '../policies/admin.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import type { ClientLevel } from '@/lib/client/scope-rules';
import { writeClientInviteInTx } from './tenant-invites';

/** At most this many Clients, and this many invitations, are listed. */
const LIST_TAKE = 200;

/** A Client's level changed on the Members page. */
export const CLIENT_LEVEL_CHANGED = 'CLIENT_LEVEL_CHANGED' as const;

export interface ClientPersonRow {
    membershipId: string;
    userId: string;
    name: string | null;
    email: string | null;
    level: ClientLevel | null;
    status: MembershipStatus;
}

export interface ClientInviteRow {
    inviteId: string;
    email: string;
    level: ClientLevel | null;
    expiresAt: string;
    createdAt: string;
}

export interface ClientPeopleView {
    people: ClientPersonRow[];
    invites: ClientInviteRow[];
}

/** Refuse a workspace outside the audit edition: Clients exist only there. */
async function assertAuditEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** The workspace's Clients, and the Client invitations still waiting. */
export async function listClientPeople(ctx: RequestContext): Promise<ClientPeopleView> {
    assertCanManageMembers(ctx);
    await assertAuditEdition(ctx);
    const now = new Date();
    return runInTenantContext(ctx, async (db) => {
        const [memberships, invites] = await Promise.all([
            db.tenantMembership.findMany({
                // A read filter, never a write: `equals` keeps the census of
                // writers (client-role-writers) reading writes only.
                where: { tenantId: ctx.tenantId, role: { equals: 'CLIENT' }, status: { not: 'REMOVED' } },
                select: {
                    id: true,
                    userId: true,
                    clientLevel: true,
                    status: true,
                    user: { select: { name: true, email: true } },
                },
                orderBy: { createdAt: 'asc' },
                take: LIST_TAKE,
            }),
            db.tenantInvite.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    role: { equals: 'CLIENT' },
                    acceptedAt: null,
                    revokedAt: null,
                    expiresAt: { gt: now },
                },
                select: { id: true, email: true, clientLevel: true, expiresAt: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: LIST_TAKE,
            }),
        ]);
        return {
            people: memberships.map((m) => ({
                membershipId: m.id,
                userId: m.userId,
                name: m.user.name,
                email: m.user.email,
                level: m.clientLevel,
                status: m.status,
            })),
            invites: invites.map((i) => ({
                inviteId: i.id,
                email: i.email,
                level: i.clientLevel,
                expiresAt: i.expiresAt.toISOString(),
                createdAt: i.createdAt.toISOString(),
            })),
        };
    });
}

export interface InviteClientResult {
    invite: TenantInvite;
    url: string;
}

/** Invite a person at the audited company, with their level. */
export async function inviteClientPerson(
    ctx: RequestContext,
    input: { email: string; level: ClientLevel },
): Promise<InviteClientResult> {
    assertCanManageMembers(ctx);
    await assertAuditEdition(ctx);
    const invite = await runInTenantContext(ctx, (db) =>
        writeClientInviteInTx(db, ctx, input.email, input.level, new Date()),
    );
    return { invite, url: `/invite/${invite.token}` };
}

/** Change a Client's level in place (owner decision 49). */
export async function setClientLevel(
    ctx: RequestContext,
    input: { membershipId: string; level: ClientLevel },
): Promise<{ membershipId: string; level: ClientLevel; changed: boolean }> {
    assertCanManageMembers(ctx);
    await assertAuditEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { id: input.membershipId, tenantId: ctx.tenantId, status: { not: 'REMOVED' } },
            select: { id: true, userId: true, role: true, clientLevel: true },
        });
        // Only a Client has a level; any other membership is not found here.
        if (!membership || membership.role !== 'CLIENT') throw notFound('Client not found');
        if (membership.clientLevel === input.level) {
            return { membershipId: membership.id, level: input.level, changed: false };
        }
        await db.tenantMembership.update({
            where: { id: membership.id },
            data: { clientLevel: input.level },
        });
        await logEvent(db, ctx, {
            action: CLIENT_LEVEL_CHANGED,
            entityType: 'TenantMembership',
            entityId: membership.id,
            details: `Client level changed from ${membership.clientLevel ?? 'none'} to ${input.level}`,
            detailsJson: {
                category: 'access',
                entityName: 'TenantMembership',
                operation: 'updated',
                targetUserId: membership.userId,
                before: { clientLevel: membership.clientLevel },
                after: { clientLevel: input.level },
                summary: 'Client level changed',
            },
        });
        return { membershipId: membership.id, level: input.level, changed: true };
    });
}

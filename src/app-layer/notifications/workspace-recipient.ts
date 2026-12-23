/**
 * The person a record names, as somebody to EMAIL about it.
 *
 * `User` is a global table with no row policy, and a record goes on naming its
 * owner or requester after they leave, so `user.findUnique` on such an id finds
 * an address the workspace may no longer write to. This reads the address
 * through an ACTIVE membership of the record's own workspace, in a role that
 * reaches the product: an External auditor and a Client open none of its
 * records (`CONFINED_ROLES`).
 *
 * `null` is "do not send". A sender that addresses several people reads their
 * memberships in one query instead, with the same two terms.
 */
import type { PrismaClient } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { CONFINED_ROLES } from '@/lib/roles';

export interface WorkspaceRecipient {
    email: string;
    name: string | null;
}

export async function resolveWorkspaceRecipient(
    db: Pick<PrismaClient, 'tenantMembership'> | PrismaTx,
    tenantId: string,
    userId: string,
): Promise<WorkspaceRecipient | null> {
    const membership = await db.tenantMembership.findFirst({
        where: { tenantId, userId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
        select: { user: { select: { email: true, name: true } } },
    });
    if (!membership?.user.email) return null;
    return { email: membership.user.email, name: membership.user.name };
}

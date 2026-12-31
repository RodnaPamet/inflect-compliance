/**
 * The row lock every change to one person's place in an organization takes
 * FIRST in its transaction: removing them, changing their role, and an audit
 * firm putting them on a client or taking them off one.
 *
 * Without it an assignment that read "still on the staff" could commit after
 * the removal that had just released every assignment, and leave a person who
 * left the firm on a client.
 *
 * ONE ORDER. This row, the organization's owner lock (`org-owner:`), each
 * workspace's independence lock, each workspace's owner lock, then the
 * workspace's rows. The two workspace locks keep the order they have
 * everywhere else, and a path that starts in a workspace never asks for this
 * row, so nobody waits for it while holding a later one. The last-owner
 * trigger takes the same order: Postgres locks the row, then fires it.
 */
import type { OrgRole, Prisma } from '@prisma/client';

export async function lockOrgMembership(
    db: Pick<Prisma.TransactionClient, '$executeRawUnsafe' | 'orgMembership'>,
    organizationId: string,
    userId: string,
): Promise<{ role: OrgRole; acceptedAt: Date | null } | null> {
    await db.$executeRawUnsafe(
        'SELECT 1 FROM "OrgMembership" WHERE "organizationId" = $1 AND "userId" = $2 FOR UPDATE',
        organizationId,
        userId,
    );
    // A second statement, so it reads what whoever held the lock committed.
    return db.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId, userId } },
        select: { role: true, acceptedAt: true },
    });
}

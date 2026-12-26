/**
 * Whether a person holds a second factor in a workspace.
 *
 * There are two kinds, and either answers the sign-in challenge: a verified
 * authenticator app (`UserMfaEnrollment`) and a passkey (`UserPasskey`). Both
 * belong to one person in ONE workspace. Every reader of the question asks it
 * here, so a workspace's policy cannot count one kind and miss the other.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** Which of `tenantIds` this person holds a second factor in. */
export async function workspacesWithSecondFactor(
    userId: string,
    tenantIds: readonly string[],
): Promise<Set<string>> {
    if (tenantIds.length === 0) return new Set();
    const ids = [...tenantIds];
    const [authenticators, passkeys] = await Promise.all([
        prisma.userMfaEnrollment.findMany({
            where: { userId, tenantId: { in: ids }, type: 'TOTP', isVerified: true },
            select: { tenantId: true },
            take: ids.length,
        }),
        prisma.userPasskey.findMany({
            where: { userId, tenantId: { in: ids } },
            select: { tenantId: true },
            distinct: ['tenantId'],
            take: ids.length,
        }),
    ]);
    return new Set([...authenticators, ...passkeys].map((row) => row.tenantId));
}

/** Whether this person holds a second factor in this workspace. */
export async function hasSecondFactor(userId: string, tenantId: string): Promise<boolean> {
    return (await workspacesWithSecondFactor(userId, [tenantId])).has(tenantId);
}

/**
 * The second factors this person holds in this workspace, for whoever is about
 * to remove one: whether the authenticator app is verified, and each passkey.
 * Read through the caller's transaction, after its lock.
 */
export async function heldSecondFactors(
    db: Pick<Prisma.TransactionClient, 'userMfaEnrollment' | 'userPasskey'>,
    userId: string,
    tenantId: string,
): Promise<{ authenticator: boolean; passkeyIds: string[] }> {
    const authenticator = await db.userMfaEnrollment.count({
        where: { userId, tenantId, type: 'TOTP', isVerified: true },
    });
    const passkeys = await db.userPasskey.findMany({ where: { userId, tenantId }, select: { id: true } });
    return { authenticator: authenticator > 0, passkeyIds: passkeys.map((p) => p.id) };
}

/** Whether anybody among `userIds` holds a second factor in this workspace. */
export async function anyoneHasSecondFactor(
    tenantId: string,
    userIds: readonly string[],
): Promise<boolean> {
    const ids = [...userIds];
    const [authenticators, passkeys] = await Promise.all([
        prisma.userMfaEnrollment.count({
            where: { userId: { in: ids }, tenantId, type: 'TOTP', isVerified: true },
        }),
        prisma.userPasskey.count({ where: { userId: { in: ids }, tenantId } }),
    ]);
    return authenticators + passkeys > 0;
}

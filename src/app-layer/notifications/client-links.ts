/**
 * Where a bell or an email sends a client user (Infleqt Audit 3e, #6240).
 *
 * A Client reaches only its own namespace (`/t/<slug>/client/**`), so a bell
 * that links to the auditors' request page is a link it is refused. Every
 * writer that may tell a Client about a request asks here which of its
 * recipients are Clients and gives those the client page instead.
 *
 * The role is read FRESH from the membership, never from the caller: a
 * person moved out of CLIENT (which no writer does, but a removal and a new
 * invitation can) is a firm member again and gets the firm's link.
 */
import type { PrismaClient } from '@prisma/client';

/** The client's own page for one request. */
export function clientRequestPath(tenantSlug: string, requestId: string): string {
    return `/t/${tenantSlug}/client/requests/${requestId}`;
}

/** The client's request list, the namespace home. */
export function clientHomePath(tenantSlug: string): string {
    return `/t/${tenantSlug}/client`;
}

/** Whether a stored link is inside the workspace's client namespace. */
export function isClientNamespaceLink(tenantSlug: string, linkUrl: string | null | undefined): boolean {
    if (typeof linkUrl !== 'string') return false;
    const path = linkUrl.split(/[?#]/)[0];
    const home = clientHomePath(tenantSlug);
    return path === home || path.startsWith(`${home}/`);
}

/** Of `userIds`, those whose ACTIVE membership in the workspace is CLIENT. */
export async function readClientUserIds(
    db: Pick<PrismaClient, 'tenantMembership'>,
    tenantId: string,
    userIds: readonly string[],
): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: [...userIds] }, status: 'ACTIVE', role: { equals: 'CLIENT' } },
        select: { userId: true },
        take: userIds.length,
    });
    return new Set(rows.map((r) => r.userId));
}

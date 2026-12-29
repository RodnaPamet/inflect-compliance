/**
 * Where somebody was a guest of a project and is nobody now (module map, 8.4g).
 *
 * Ending a guest's access to their last project ends their membership, and with it goes
 * every trace of them but the invitation they once accepted. That is what this reads, so
 * that whoever follows an old link is told that their access ended, and whom to ask, and
 * not that they have no access "yet" or that a page is missing. By the address they are
 * signed in with, which is the one the invitation was accepted under; a workspace they
 * belong to again, in any role and any state, is not among them.
 */
import prisma from '@/lib/prisma';

/** The names of those workspaces, by slug. Asked only where somebody was refused: at `/no-tenant` and in the tenant layout. */
export async function workspacesEndedAsGuest(userId: string, email: string | null | undefined): Promise<ReadonlyMap<string, string>> {
    if (!email) return new Map();
    const accepted = await prisma.tenantInvite.findMany({
        where: { email: email.toLowerCase().trim(), role: { equals: 'PROJECT_GUEST' }, acceptedAt: { not: null }, tenant: { deletedAt: null, memberships: { none: { userId } } } },
        select: { tenant: { select: { slug: true, name: true } } },
        orderBy: { acceptedAt: 'desc' },
        take: 20,
    });
    return new Map(accepted.map((i) => [i.tenant.slug, i.tenant.name]));
}

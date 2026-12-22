/**
 * How far an act of a workspace's administrator may reach a person.
 *
 * One account can belong to several customers. Most of what an administrator
 * does to a member stays in the workspace, but some acts land on the ACCOUNT:
 * raising `User.sessionVersion` signs the person out everywhere, `User.name`
 * is what every workspace shows. A membership alone does not answer whether
 * that is this administrator's to do, because a workspace can hold a
 * membership of somebody who never agreed to it: its identity provider names
 * the address, or the person was added with the organization.
 *
 * So an act on the account asks for one of two things here:
 *
 *   1. the person's ACTIVE membership in this workspace records that they
 *      joined it themselves (`TenantMembership.acceptedAt`); or
 *   2. the person belongs to no other customer, so there is nobody else the
 *      act could reach.
 *
 * "Another customer" is a live workspace outside this workspace's
 * organization, or a membership of another organization.
 *
 * When neither holds, the act is the workspace's own: it is limited to this
 * workspace, and the caller says so in its result. Data-subject requests are
 * read under the first half of the same rule, in SQL
 * (`scopedToTenantMembers` in `usecases/dsar-register.ts`, and the table's
 * row policy).
 */
import { prisma } from '@/lib/prisma';

/**
 * `EVERYWHERE`: the act may change the account, for every workspace the
 * person belongs to. `THIS_WORKSPACE`: only what they have in this one.
 */
export type PersonReach = 'EVERYWHERE' | 'THIS_WORKSPACE';

/** Which of these people belong to a customer other than this workspace's. */
export async function belongingToAnotherCustomer(
    tenantId: string,
    userIds: readonly string[],
): Promise<ReadonlySet<string>> {
    if (userIds.length === 0) return new Set();
    const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { organizationId: true },
    });
    const organizationId = tenant?.organizationId ?? null;

    const [memberships, orgMemberships] = await Promise.all([
        prisma.tenantMembership.findMany({
            where: {
                userId: { in: [...userIds] },
                tenantId: { not: tenantId },
                status: { notIn: ['DEACTIVATED', 'REMOVED'] },
                tenant: {
                    deletedAt: null,
                    // `not` alone would also drop the workspaces that have no
                    // organization, because NULL compares to nothing.
                    ...(organizationId
                        ? { OR: [{ organizationId: null }, { organizationId: { not: organizationId } }] }
                        : {}),
                },
            },
            select: { userId: true },
            distinct: ['userId'],
        }),
        prisma.orgMembership.findMany({
            where: {
                userId: { in: [...userIds] },
                ...(organizationId ? { organizationId: { not: organizationId } } : {}),
            },
            select: { userId: true },
            distinct: ['userId'],
        }),
    ]);
    return new Set([...memberships, ...orgMemberships].map((m) => m.userId));
}

/** Sort these people by how far an act of this workspace may reach them. */
export async function splitByReach(
    tenantId: string,
    userIds: readonly string[],
): Promise<{ everywhere: string[]; thisWorkspace: string[] }> {
    if (userIds.length === 0) return { everywhere: [], thisWorkspace: [] };
    const agreed = await prisma.tenantMembership.findMany({
        where: {
            tenantId,
            userId: { in: [...userIds] },
            status: 'ACTIVE',
            acceptedAt: { not: null },
        },
        select: { userId: true },
    });
    const agreedIds = new Set(agreed.map((m) => m.userId));
    const elsewhere = await belongingToAnotherCustomer(
        tenantId,
        userIds.filter((id) => !agreedIds.has(id)),
    );
    return {
        everywhere: userIds.filter((id) => !elsewhere.has(id)),
        thisWorkspace: userIds.filter((id) => elsewhere.has(id)),
    };
}

/** How far an act of this workspace may reach one person. */
export async function readPersonReach(tenantId: string, userId: string): Promise<PersonReach> {
    const { thisWorkspace } = await splitByReach(tenantId, [userId]);
    return thisWorkspace.length > 0 ? 'THIS_WORKSPACE' : 'EVERYWHERE';
}

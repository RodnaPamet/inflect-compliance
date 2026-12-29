/**
 * The two parties of an audit, for a document that names both: the client company,
 * which is the workspace, and the audit firm, which is its organization. Only the two
 * names are read. With the owning client, because the row of an organization is seen
 * only by its own members, and somebody who does the audit need not be one.
 */
import prisma from '@/lib/prisma';

export async function readPartyNames(tenantId: string): Promise<{ client: string; firm: string | null }> {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, organization: { select: { name: true } } } });
    return { client: tenant.name, firm: tenant.organization?.name ?? null };
}

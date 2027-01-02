/**
 * Run `act` on a day when workspace `tenantId` buys `moduleId` by the seat and nobody but
 * `seated` holds one: a live plan of the workspace's organization that counts as many
 * seats as they take, each claimed. A workspace without an organization is given one for
 * the time. Everything is as it was afterwards, also when `act` throws.
 *
 * For the places that choose people (#6939): what a person may do themselves without a
 * seat is the module gate's, which `tests/integration/module-seats.test.ts` holds.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

export async function withSeatsFor<T>(
    prisma: PrismaClient,
    tenantId: string,
    moduleId: 'CRM' | 'ERP',
    seated: readonly string[],
    act: () => Promise<T>,
): Promise<T> {
    const { organizationId: had } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { organizationId: true } });
    const mark = `seats-${randomUUID().slice(0, 12)}`;
    const organizationId = had ?? (await prisma.organization.create({ data: { name: mark, slug: mark } })).id;
    if (!had) await prisma.tenant.update({ where: { id: tenantId }, data: { organizationId } });
    const plan = await prisma.organizationModuleSubscription.create({
        data: { organizationId, offer: moduleId, status: 'ACTIVE', provider: 'OPERATOR', seats: Math.max(1, seated.length), lastEventAt: new Date() },
    });
    try {
        await prisma.organizationModuleSeat.createMany({
            data: seated.map((userId) => ({ organizationId, module: moduleId, state: 'CLAIMED' as const, userId, claimedAt: new Date() })),
        });
        return await act();
    } finally {
        await prisma.organizationModuleSeat.deleteMany({ where: { organizationId, module: moduleId } });
        await prisma.organizationModuleSubscription.delete({ where: { id: plan.id } });
        if (!had) {
            await prisma.tenant.update({ where: { id: tenantId }, data: { organizationId: null } });
            await prisma.organization.delete({ where: { id: organizationId } });
        }
    }
}

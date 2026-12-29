/**
 * The day after a plan of the project module lapsed (Islestone module 8.1b): the
 * module is on sale (`withModuleOnSale`), its payment failed, its grace is over, and
 * it may only be read, whatever its grant says and wherever the server runs. The real
 * readers answer from the row, so nothing else has to be told.
 */
import type { PrismaClient } from '@prisma/client';

import { withModuleOnSale } from './module-on-sale';

const DAY = 86_400_000;

/** Run `act` while the plan of the workspace's organization has lapsed; afterwards it is paid (`act` may pay it before), and its row goes. */
export async function withPmPlanLapsed<T>(prisma: PrismaClient, tenantId: string, act: (paid: () => Promise<void>) => Promise<T>): Promise<T> {
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { organizationId: true } });
    const { id } = await prisma.organizationModuleSubscription.create({
        data: { organizationId: organizationId!, offer: 'PM', provider: 'OPERATOR', status: 'PAST_DUE', graceEndsAt: new Date(Date.now() - DAY), lastEventAt: new Date(Date.now() - 30 * DAY) },
    });
    try {
        return await withModuleOnSale('PM', () =>
            act(async () => {
                await prisma.organizationModuleSubscription.update({ where: { id }, data: { status: 'ACTIVE', graceEndsAt: null, version: { increment: 1 }, lastEventAt: new Date() } });
            }),
        );
    } finally {
        await prisma.organizationModuleSubscription.delete({ where: { id } });
    }
}

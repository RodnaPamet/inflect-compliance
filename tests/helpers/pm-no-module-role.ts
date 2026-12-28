/**
 * A member who for a while sees nothing of the PM module: their workspace role is
 * AI_ADMIN, which has no role in the module by itself, and the row that gave them one
 * is away. What the suites did with a stored GUEST until part 8.4f: that row is a
 * project guest's alone now, and a guest sees the projects that name them.
 */
import type { PrismaClient } from '@prisma/client';

export async function withoutModuleRole<T>(prisma: PrismaClient, tenantId: string, userId: string, run: () => Promise<T>): Promise<T> {
    const where = { tenantId_userId: { tenantId, userId } };
    const { role } = await prisma.tenantMembership.findUniqueOrThrow({ where, select: { role: true } });
    const rows = await prisma.tenantModuleRole.findMany({ where: { tenantId, userId, module: 'PM' } });
    await prisma.tenantModuleRole.deleteMany({ where: { tenantId, userId, module: 'PM' } });
    await prisma.tenantMembership.update({ where, data: { role: 'AI_ADMIN' } });
    try {
        return await run();
    } finally {
        await prisma.tenantMembership.update({ where, data: { role } });
        for (const { module, role: held } of rows) await prisma.tenantModuleRole.create({ data: { tenantId, userId, module, role: held } });
    }
}

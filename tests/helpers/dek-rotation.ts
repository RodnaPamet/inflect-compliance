/**
 * The previous key of a workspace is kept for a fixed time after a rotation,
 * counted from `Tenant.dekRotatedAt`. A test that needs the state after that
 * time moves the stamp back rather than waiting.
 */
import type { PrismaClient } from '@prisma/client';

export async function elapseDekHold(prisma: PrismaClient, tenantId: string): Promise<void> {
    await prisma.$executeRawUnsafe(
        `UPDATE "Tenant" SET "dekRotatedAt" = "dekRotatedAt" - INTERVAL '2 days' WHERE id = $1`,
        tenantId,
    );
}

/**
 * The per-tenant lock every save that switches an HRIS connection on queues on.
 *
 * "One enabled HRIS connection per tenant" is a count, then a write. Under READ
 * COMMITTED two saves at once each count before the other has committed, and
 * both switch theirs on.
 *
 * Take it FIRST in the transaction, before reading the connection: a count that
 * runs after it returns sees whatever the save that held it before committed.
 * Switching one off does not take it, because it can only free the slot.
 */
import type { Prisma } from '@prisma/client';

export function hrisConnectionLockKey(tenantId: string): string {
    return `hris-connection:${tenantId}`;
}

export async function lockHrisConnections(
    db: Pick<Prisma.TransactionClient, '$executeRawUnsafe'>,
    tenantId: string,
): Promise<void> {
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, hrisConnectionLockKey(tenantId));
}

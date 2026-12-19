/**
 * The PM module's work-item graph lock (Islestone module A2; Islestone's
 * `work-item-graph-lock.ts`, same licensor).
 *
 * Every write to BLOCKS edges or `parentId` takes it FIRST in its
 * transaction, before any row lock, so the cycle check over every edge and
 * the depth check over the sub-item tree read a graph no other writer is
 * changing. It is a transaction-scoped advisory lock per workspace, and it
 * runs only inside the workspace's graph queue (`inWorkItemGraphQueue`).
 */
import type { Prisma } from '@prisma/client';

import { InternalError } from '@/lib/errors/types';

import { holdsWorkItemGraphTurn } from './work-item-graph-queue';

/** The advisory lock's key: the PM module's own, never a Platform key. */
export function workItemGraphLockKey(tenantId: string): string {
    return `pm-work-item-graph:${tenantId}`;
}

export async function lockWorkItemGraph(db: Pick<Prisma.TransactionClient, '$executeRawUnsafe'>, tenantId: string): Promise<void> {
    if (!holdsWorkItemGraphTurn(tenantId)) {
        throw new InternalError('lockWorkItemGraph runs only inside inWorkItemGraphQueue for its workspace.');
    }
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, workItemGraphLockKey(tenantId));
}

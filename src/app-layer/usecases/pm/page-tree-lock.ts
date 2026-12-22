/**
 * The per-workspace lock and queue every write to a PM page tree takes
 * (Islestone module A24; Islestone's `src/app-layer/usecases/page-tree-lock.ts`,
 * sub-phase 4.1a, same licensor; its owner decisions 173, 254 and 341).
 *
 * Every write that changes `Page.parentId`, `projectId` or `sortKey` (a
 * create, a move, a reorder), every delete and restore and every purge and
 * rebalance pass takes `pg_advisory_xact_lock(hashtext('pm-page-tree:' ||
 * tenantId))` FIRST, then the page rows it changes in id order, so the cycle,
 * depth and placement checks that follow read the committed result of
 * whichever write held the lock before. One lock serves both kinds of tree: a
 * move between trees changes both.
 *
 * Before its transaction, a tree write waits its workspace's turn in the
 * process (`inPageTreeQueue`, the module's one queue implementation), so a
 * burst of moves does not hold the pool's connections while it waits;
 * `lockPageTree` throws outside it.
 */
import type { Prisma } from '@prisma/client';

import { InternalError } from '@/lib/errors/types';

import { keyedWriteQueue } from './write-queue';

/** Page-tree writes of one workspace that run at once in a process: the lock serialises them anyway. */
export const PAGE_TREE_WRITES_PER_WORKSPACE = 1;

const queue = keyedWriteQueue({ concurrency: PAGE_TREE_WRITES_PER_WORKSPACE });

/** Run `fn` at its workspace's turn among page-tree writes (at once when this context already holds it). */
export async function inPageTreeQueue<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    return queue.run(tenantId, fn);
}

/** The advisory lock's key: the PM module's own, never a Platform key. */
export function pageTreeLockKey(tenantId: string): string {
    return `pm-page-tree:${tenantId}`;
}

export async function lockPageTree(db: Pick<Prisma.TransactionClient, '$executeRawUnsafe'>, tenantId: string): Promise<void> {
    if (!queue.holds(tenantId)) {
        throw new InternalError('lockPageTree runs only inside inPageTreeQueue for its workspace.');
    }
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, pageTreeLockKey(tenantId));
}

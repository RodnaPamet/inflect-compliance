/**
 * The per-workspace lock and queue every write to the PM goal tree takes
 * (Islestone module A16; Islestone's `goal-tree-lock.ts`, sub-phase 3.2a, same
 * licensor; its ADR 0002 §2 and owner decision 173).
 *
 * Every write that changes `Goal.parentId` or `Initiative.goalId`, every goal
 * delete, every restore and every purge pass takes
 * `pg_advisory_xact_lock(hashtext('pm-goal-tree:' || tenantId))` FIRST, so the
 * cycle and depth checks that follow read the committed result of whichever
 * write held the lock before: two re-parents could otherwise each pass the
 * check and together break it. A write that also touches items takes it before
 * any item row. Naming an item's goal does not take it: that changes no tree
 * link, and the goal is read `FOR KEY SHARE`.
 *
 * Before its transaction, a tree write waits its workspace's turn in the
 * process (`inGoalTreeQueue`, the module's one queue implementation), so a
 * waiter holds no pooled connection; `lockGoalTree` throws outside it.
 */
import type { Prisma } from '@prisma/client';

import { InternalError } from '@/lib/errors/types';

import { keyedWriteQueue } from './write-queue';

/** Goal-tree writes of one workspace that run at once in a process: the lock serialises them anyway. */
export const GOAL_TREE_WRITES_PER_WORKSPACE = 1;

const queue = keyedWriteQueue({ concurrency: GOAL_TREE_WRITES_PER_WORKSPACE });

/** Run `fn` at its workspace's turn among goal-tree writes (at once when this context already holds it). */
export async function inGoalTreeQueue<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    return queue.run(tenantId, fn);
}

/** As {@link inGoalTreeQueue} when the write changes the tree; at once otherwise. */
export async function inGoalTreeQueueIf<T>(changesTree: boolean, tenantId: string, fn: () => Promise<T>): Promise<T> {
    return changesTree ? inGoalTreeQueue(tenantId, fn) : fn();
}

/** The advisory lock's key: the PM module's own, never a Platform key. */
export function goalTreeLockKey(tenantId: string): string {
    return `pm-goal-tree:${tenantId}`;
}

export async function lockGoalTree(db: Pick<Prisma.TransactionClient, '$executeRawUnsafe'>, tenantId: string): Promise<void> {
    if (!queue.holds(tenantId)) {
        throw new InternalError('lockGoalTree runs only inside inGoalTreeQueue for its workspace.');
    }
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, goalTreeLockKey(tenantId));
}

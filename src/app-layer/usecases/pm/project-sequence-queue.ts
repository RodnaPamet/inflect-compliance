/**
 * PM writes that take a project's key-sequence row wait their turn in this
 * process before they open a transaction (Islestone's owner decision 174;
 * Islestone module A2): creates, reorders and a board drop that places the
 * item.
 *
 * A create claims its number from the project's `ProjectKeySequence` row, and
 * a placement computes its `sortKey` under the same row's lock, held until
 * commit, so these writes in one project are serial whatever this module
 * does. What it changes is WHERE they wait: without it each waiter holds a
 * pooled connection inside an open transaction, and a burst empties the pool
 * (`logEvent` appends on its own connection, so the head of the queue needs a
 * second one). Here they wait without a connection. The queue is per process;
 * the row lock stays the guarantee across processes.
 *
 * Copied from Islestone (`src/app-layer/usecases/project-sequence-queue.ts`),
 * same licensor.
 */
import { keyedWriteQueue } from './write-queue';

/** One write at a time per project: the sequence row serialises them anyway. */
const queue = keyedWriteQueue({ concurrency: 1 });

/**
 * Run `fn` once every write queued before it in the same project has finished
 * (at once when this context already runs in that project's turn). A write
 * that also takes the workspace's graph lock enters the graph queue first.
 */
export async function inProjectSequenceQueue<T>(tenantId: string, projectId: string, fn: () => Promise<T>): Promise<T> {
    return queue.run(`${tenantId}:${projectId}`, fn);
}

/** How many projects have a write running or waiting (for tests). */
export function queuedProjectCount(): number {
    return queue.size();
}

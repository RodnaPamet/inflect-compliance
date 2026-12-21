/**
 * PM intake writes that serialise on one row wait their turn in this process
 * before they open a transaction (Islestone module A9b; Islestone's
 * `usecases/intake-write-queue.ts`, Hardening H2f, same licensor; the pattern
 * of `project-sequence-queue.ts`).
 *
 * A public submit counts a form's and its workspace's daily caps under the
 * form's row lock, so it is serial in its key whatever this module does. What
 * it changes is where a waiter waits: without it each waiter holds a pooled
 * connection inside an open transaction while it waits on the row lock, and
 * the writer at the head needs a second connection for its audit append, so a
 * flood empties the pool and every transaction expires (Islestone measured
 * 200 simultaneous submits, none taken). Here they wait without a connection.
 * The queue is per process; the row lock stays the guarantee across processes.
 */
import { keyedWriteQueue } from './write-queue';

/** One write at a time per key: the row lock serialises them anyway. */
const queue = keyedWriteQueue({ concurrency: 1 });

/** Run `fn` once every write queued before it under the same key has finished. */
export async function inIntakeWriteQueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return queue.run(key, fn);
}

/** How many keys have a write running or waiting (for tests). */
export function queuedIntakeKeyCount(): number {
    return queue.size();
}

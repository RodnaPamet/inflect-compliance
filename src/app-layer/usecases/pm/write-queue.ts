/**
 * The PM module's one in-process write queue (Islestone; module map, F2;
 * Islestone's owner decisions 174 and 254). Writes that serialise on one
 * database lock wait their turn here, keyed by what they lock, before they
 * open their transaction, so a waiter holds no pooled connection.
 *
 * Why it exists: a transaction that waits on a row or advisory lock holds a
 * pooled connection the whole time, and the writer at the head of such a
 * queue needs a second one for its audit append (`logEvent` appends on its
 * own connection). With enough waiters every PgBouncer server connection is
 * held by a waiter, the head waits for one, and every transaction expires.
 * Islestone measured it three times (24 of 25 simultaneous creates in one
 * project, every one of 200 public submits, 31 of 35 intake accepts).
 *
 * Each user is a module of its own that names its key and its concurrency
 * (from A2: a project's key-sequence row, a workspace's work-item graph).
 * `tests/guards/pm-today-clock-and-queue-seams.test.ts` holds the
 * module's code to this one implementation.
 *
 *   - **First in, first out** per key; at most `concurrency` writes run at
 *     once under one key, the rest wait without a connection. A burst over
 *     the bound waits; nothing here refuses.
 *   - **Re-entrant.** A write already running under a key (in this async
 *     context) that reaches the same queue and key again runs at once: a
 *     queued usecase calling another never waits on itself. Different queues
 *     nest in the order their locks are taken, as the transactions take them.
 *   - **Per process.** The database lock stays the guarantee across
 *     processes; what a second app container loses is only the bound on held
 *     connections.
 *
 * Copied from Islestone (`src/app-layer/usecases/write-queue.ts`), same licensor.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { InternalError } from '@/lib/errors/types';

export interface KeyedWriteQueue {
    /** Run `fn` at its turn under `key` (at once when this context already runs under it). */
    run<T>(key: string, fn: () => Promise<T>): Promise<T>;
    /** Whether the current async context runs under `key` in this queue. */
    holds(key: string): boolean;
    /** How many keys have a write running or waiting (for tests). */
    size(): number;
}

interface KeyState {
    running: number;
    waiters: Array<() => void>;
}

export function keyedWriteQueue(options: { concurrency: number }): KeyedWriteQueue {
    const { concurrency } = options;
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new InternalError('A write queue runs at least one write per key.');
    const states = new Map<string, KeyState>();
    const held = new AsyncLocalStorage<ReadonlySet<string>>();

    const holds = (key: string) => held.getStore()?.has(key) === true;

    async function acquire(key: string): Promise<void> {
        let state = states.get(key);
        if (!state) {
            state = { running: 0, waiters: [] };
            states.set(key, state);
        }
        if (state.running < concurrency) {
            state.running += 1;
            return;
        }
        // The releasing write hands its slot over (running stays counted).
        await new Promise<void>((resolve) => state.waiters.push(resolve));
    }

    function release(key: string): void {
        const state = states.get(key);
        if (!state) return;
        const next = state.waiters.shift();
        if (next) {
            next();
            return;
        }
        state.running -= 1;
        if (state.running === 0) states.delete(key);
    }

    return {
        async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
            if (holds(key)) return fn();
            await acquire(key);
            try {
                const outer = held.getStore();
                return await held.run(new Set([...(outer ?? []), key]), fn);
            } finally {
                release(key);
            }
        },
        holds,
        size: () => states.size,
    };
}

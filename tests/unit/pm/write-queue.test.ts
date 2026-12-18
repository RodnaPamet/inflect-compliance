/**
 * The PM module's one in-process write queue (Islestone; module map, F2;
 * `src/app-layer/usecases/pm/write-queue.ts`): first in, first out per key,
 * at most `concurrency` at once, re-entrant, and a failure releasing its turn.
 * Copied from Islestone's `tests/unit/usecases/write-queue.test.ts`; the
 * graph and project queues it also tested arrive with A2.
 */
import { keyedWriteQueue } from '@/app-layer/usecases/pm/write-queue';

function gate() {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { opened, open };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('keyedWriteQueue', () => {
    it('runs one write per key at a time, first in first out, and other keys alongside', async () => {
        const queue = keyedWriteQueue({ concurrency: 1 });
        const order: string[] = [];
        const first = gate();
        const a1 = queue.run('a', async () => {
            order.push('a1 start');
            await first.opened;
            order.push('a1 end');
        });
        const a2 = queue.run('a', async () => {
            order.push('a2');
        });
        const b1 = queue.run('b', async () => {
            order.push('b1');
        });
        await tick();
        expect(order).toEqual(['a1 start', 'b1']);
        expect(queue.size()).toBe(1);
        first.open();
        await Promise.all([a1, a2, b1]);
        expect(order).toEqual(['a1 start', 'b1', 'a1 end', 'a2']);
        expect(queue.size()).toBe(0);
    });

    it('never runs more than its concurrency under one key, and a burst over it waits rather than failing', async () => {
        const queue = keyedWriteQueue({ concurrency: 3 });
        let running = 0;
        let peak = 0;
        const writes = Array.from({ length: 25 }, (_, i) =>
            queue.run('k', async () => {
                running += 1;
                peak = Math.max(peak, running);
                await tick();
                running -= 1;
                return i;
            }),
        );
        expect(await Promise.all(writes)).toEqual(Array.from({ length: 25 }, (_, i) => i));
        expect(peak).toBe(3);
        expect(queue.size()).toBe(0);
    });

    it('lets a write that already holds the key run again at once (it never waits on itself)', async () => {
        const queue = keyedWriteQueue({ concurrency: 1 });
        const result = await queue.run('k', async () => {
            expect(queue.holds('k')).toBe(true);
            return queue.run('k', async () => 'nested');
        });
        expect(result).toBe('nested');
        expect(queue.holds('k')).toBe(false);
    });

    it('releases the turn when a write fails', async () => {
        const queue = keyedWriteQueue({ concurrency: 1 });
        await expect(queue.run('k', async () => {
            throw new Error('boom');
        })).rejects.toThrow('boom');
        expect(await queue.run('k', async () => 'next')).toBe('next');
        expect(queue.size()).toBe(0);
    });

    it('refuses a concurrency below one', () => {
        expect(() => keyedWriteQueue({ concurrency: 0 })).toThrow();
    });
});

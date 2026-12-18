/**
 * One tool call at a time, per run (Inspect 1.7, owner decision 2026-12-18).
 *
 * The review latch refuses only a call that STARTS after a flag. Flue started a
 * turn's calls side by side, so a read asked for beside a flagged one completed
 * 5 ms after the flag (run 50328498677). These tests hold the property the fix
 * rests on: a call queued while another runs starts only once that one has
 * settled, so whatever the first recorded is in place when the second begins.
 */
import { SerialQueue, serialised } from '@/lib/agentic/engine-tools/serial-queue';
import { ReviewLatch } from '@/lib/agentic/engine-tools/review-latch';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
}

describe('SerialQueue', () => {
    it('starts a queued call only after the one before it settled', async () => {
        const queue = new SerialQueue();
        const events: string[] = [];
        const gate = deferred();
        const first = queue.run(async () => {
            events.push('first:start');
            await gate.promise;
            events.push('first:end');
        });
        const second = queue.run(async () => {
            events.push('second:start');
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(events).toEqual(['first:start']);
        gate.resolve();
        await Promise.all([first, second]);
        expect(events).toEqual(['first:start', 'first:end', 'second:start']);
    });

    it('goes on past a call that threw, and hands the throw to that call alone', async () => {
        const queue = new SerialQueue();
        const failed = queue.run(async () => {
            throw new Error('boom');
        });
        const next = queue.run(async () => 'ran');
        await expect(failed).rejects.toThrow('boom');
        await expect(next).resolves.toBe('ran');
    });
});

describe('serialised tools and the review latch', () => {
    it('refuses a call started beside a flagged one', async () => {
        const latch = new ReviewLatch();
        const queue = new SerialQueue();
        const read = (flag: boolean) =>
            serialised(queue, {
                name: flag ? 'list_findings' : 'list_risks',
                run: async (_context: { id: string }) => {
                    latch.assertNotTripped(flag ? 'list_findings' : 'list_risks');
                    await new Promise((r) => setTimeout(r, 5));
                    if (flag) {
                        latch.check(
                            { blocked: false, reviewRequired: true, direction: 'inbound', verdict: 'SUSPICIOUS', ruleIds: ['inj.rule'] } as never,
                            'list_findings',
                            'result',
                        );
                    }
                    return 'ok';
                },
            });
        // Both asked for in one model turn, started together.
        const [findings, risks] = await Promise.allSettled([read(true).run({ id: 'a' }), read(false).run({ id: 'b' })]);
        expect(findings.status).toBe('rejected');
        expect(risks.status).toBe('rejected');
        expect(String((risks as PromiseRejectedResult).reason)).toContain('ai_guard_review_required');
    });

    it('without the queue, the same two calls let the second through', async () => {
        const latch = new ReviewLatch();
        const call = async (flag: boolean) => {
            latch.assertNotTripped(flag ? 'list_findings' : 'list_risks');
            await new Promise((r) => setTimeout(r, 5));
            if (flag) {
                latch.check(
                    { blocked: false, reviewRequired: true, direction: 'inbound', verdict: 'SUSPICIOUS', ruleIds: ['inj.rule'] } as never,
                    'list_findings',
                    'result',
                );
            }
            return 'ok';
        };
        const [, risks] = await Promise.allSettled([call(true), call(false)]);
        expect(risks.status).toBe('fulfilled');
    });
});

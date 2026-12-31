/**
 * The PM module's transaction wrappers (Islestone; module map, F2;
 * `src/lib/pm/db-context.ts`): a committed write publishes its notices and
 * then runs its deferred work, a thrown one does neither, a read context
 * records nothing, and the module's part of a transaction Platform opened
 * leaves both for the commit. Platform's wrappers are stood in for by ones that
 * call the callback with a fake transaction client, so the test is about the
 * collector's binding, not row-level security.
 */
const mockPublish = jest.fn(async (..._args: unknown[]) => true);
jest.mock('@/lib/pm/live/publish', () => {
    const actual = jest.requireActual('@/lib/pm/live/publish');
    return { ...actual, publishChangeNotices: (...args: unknown[]) => mockPublish(...args) };
});
jest.mock('@/lib/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, cb: (tx: unknown) => Promise<unknown>) => cb({ $queryRaw: jest.fn(async () => []) })),
    runInTenantReadContext: jest.fn(async (_ctx: unknown, cb: (tx: unknown) => Promise<unknown>) => cb({ $queryRaw: jest.fn(async () => []) })),
}));

import { runInPmContext, runInPmReadContext, runPmPartOfTransaction } from '@/lib/pm/db-context';
import { collectorOf, deferAfterCommit, deferBeforeCommit, recordNotice } from '@/lib/pm/live/collector';
import { _resetNoticeRateForTesting } from '@/lib/pm/live/notice-rate';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

const ctx = { tenantId: 't1', userId: 'u1', requestId: 'r1' } as unknown as RequestContext;
const notice = { kind: 'notification' as const, userId: 'u2' };

beforeEach(() => {
    mockPublish.mockClear();
    _resetNoticeRateForTesting();
});

describe('runInPmContext', () => {
    it('publishes what the transaction recorded once it returns, then runs the deferred work', async () => {
        const order: string[] = [];
        mockPublish.mockImplementationOnce(async () => {
            order.push('publish');
            return true;
        });
        const value = await runInPmContext(ctx, async (db) => {
            recordNotice(db, 't1', notice);
            deferAfterCommit(db, 't1', () => void order.push('deferred'));
            order.push('write');
            return 42;
        });
        expect(value).toBe(42);
        expect(order).toEqual(['write', 'publish', 'deferred']);
        expect(mockPublish).toHaveBeenCalledWith('t1', [notice]);
    });

    it('a transaction that throws publishes nothing and runs nothing', async () => {
        const deferred = jest.fn();
        await expect(
            runInPmContext(ctx, async (db) => {
                recordNotice(db, 't1', notice);
                deferAfterCommit(db, 't1', deferred);
                throw new Error('rolled back');
            }),
        ).rejects.toThrow('rolled back');
        expect(mockPublish).not.toHaveBeenCalled();
        expect(deferred).not.toHaveBeenCalled();
    });
});

describe('runPmPartOfTransaction', () => {
    const platformTx = () => ({ $queryRaw: jest.fn(async () => []) }) as unknown as PrismaTx;

    it('makes the deferred writes before it ends, and leaves the notices and the rest to its caller', async () => {
        const tx = platformTx();
        const order: string[] = [];
        const afterCommit = await runPmPartOfTransaction(tx, ctx, async () => {
            deferBeforeCommit(tx, 't1', async () => {
                order.push('end of the part');
                deferAfterCommit(tx, 't1', () => void order.push('deferred by the end'));
            });
            deferAfterCommit(tx, 't1', () => void order.push('deferred'));
            recordNotice(tx, 't1', notice);
            order.push('write');
        });
        expect(order).toEqual(['write', 'end of the part']);
        expect(mockPublish).not.toHaveBeenCalled();
        // Platform's own statements that follow are not the module's.
        expect(collectorOf(tx)).toBeUndefined();
        await afterCommit();
        expect(mockPublish).toHaveBeenCalledWith('t1', [notice]);
        expect(order).toEqual(['write', 'end of the part', 'deferred', 'deferred by the end']);
    });

    it('a write a deferred write defers is made too, after those already waiting', async () => {
        const tx = platformTx();
        const order: string[] = [];
        await runPmPartOfTransaction(tx, ctx, async () => {
            deferBeforeCommit(tx, 't1', async () => {
                order.push('first');
                deferBeforeCommit(tx, 't1', async () => void order.push('what the first asked for'));
            });
            deferBeforeCommit(tx, 't1', async () => void order.push('second'));
        });
        expect(order).toEqual(['first', 'second', 'what the first asked for']);
    });

    it('two parts of one transaction each keep their own', async () => {
        const tx = platformTx();
        const order: string[] = [];
        const part = (name: string) =>
            runPmPartOfTransaction(tx, ctx, async () => {
                deferBeforeCommit(tx, 't1', async () => void order.push(`${name} ends`));
                deferAfterCommit(tx, 't1', () => void order.push(`after ${name}`));
            });
        const left = [await part('first'), await part('second')];
        for (const work of left) await work();
        expect(order).toEqual(['first ends', 'second ends', 'after first', 'after second']);
    });

    it('a part that throws, or whose deferred write does, fails the transaction and leaves nothing behind', async () => {
        const tx = platformTx();
        await expect(runPmPartOfTransaction(tx, ctx, async () => { throw new Error('refused'); })).rejects.toThrow('refused');
        await expect(runPmPartOfTransaction(tx, ctx, async () => deferBeforeCommit(tx, 't1', async () => { throw new Error('not written'); }))).rejects.toThrow('not written');
        expect(collectorOf(tx)).toBeUndefined();
        expect(mockPublish).not.toHaveBeenCalled();
    });
});

describe('runInPmReadContext', () => {
    it('refuses a record: a read never notifies', async () => {
        await expect(runInPmReadContext(ctx, async (db) => recordNotice(db, 't1', notice))).rejects.toThrow(/read context/);
        expect(mockPublish).not.toHaveBeenCalled();
    });
});

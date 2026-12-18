/**
 * The PM module's transaction wrappers (Islestone; module map, F2;
 * `src/lib/pm/db-context.ts`): a committed write publishes its notices and
 * then runs its deferred work, a thrown one does neither, and a read
 * context records nothing. Platform's wrappers are stood in for by ones that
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

import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { deferAfterCommit, recordNotice } from '@/lib/pm/live/collector';
import { _resetNoticeRateForTesting } from '@/lib/pm/live/notice-rate';
import type { RequestContext } from '@/app-layer/types';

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

describe('runInPmReadContext', () => {
    it('refuses a record: a read never notifies', async () => {
        await expect(runInPmReadContext(ctx, async (db) => recordNotice(db, 't1', notice))).rejects.toThrow(/read context/);
        expect(mockPublish).not.toHaveBeenCalled();
    });
});

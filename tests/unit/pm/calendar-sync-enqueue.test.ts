/**
 * Queueing calendar sync (Islestone module A18a; Islestone's
 * `calendar-sync-enqueue.ts`, its decision 233): job ids a queue accepts and a
 * burst collapses on, a queue that is down never thrown into the write that
 * asked, and nothing gathered while the deployment's switch is closed. What a
 * committed change queues is proved against a database
 * (`tests/integration/pm-calendar-sync.test.ts`).
 */
const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...args: unknown[]) => mockEnqueue(...args) }));
const mockDefer = jest.fn((..._args: unknown[]) => true);
jest.mock('@/lib/pm/live/collector', () => ({ deferAfterCommit: (...args: unknown[]) => mockDefer(...args) }));

import { enqueueConnectionSync, enqueueTeardowns, syncCalendars, syncJobId, teardownJobId } from '@/app-layer/usecases/pm/calendar-sync-enqueue';
import type { PrismaTx } from '@/lib/db-context';

import { makeRequestContext } from '../../helpers/make-context';

const NOW = Date.UTC(2027, 0, 14, 9, 7, 30);
const MINUTE = 60_000;

describe('queueing calendar sync', () => {
    const saved = process.env.PM_CALENDAR_SYNC;
    beforeEach(() => {
        jest.clearAllMocks();
        mockEnqueue.mockResolvedValue({ id: 'job' });
    });
    afterAll(() => {
        if (saved === undefined) delete process.env.PM_CALENDAR_SYNC;
        else process.env.PM_CALENDAR_SYNC = saved;
    });

    it('names a run by its minute and a teardown by its quarter hour, without a colon', () => {
        expect(syncJobId('c1', NOW)).toBe(syncJobId('c1', NOW + 20_000));
        expect(syncJobId('c1', NOW)).not.toBe(syncJobId('c1', NOW + MINUTE));
        expect(teardownJobId('c1', NOW)).toBe(teardownJobId('c1', NOW + 5 * MINUTE));
        expect(teardownJobId('c1', NOW)).not.toBe(teardownJobId('c1', NOW + 15 * MINUTE));
        expect([syncJobId('c1', NOW), teardownJobId('c1', NOW)].filter((id) => id.includes(':'))).toEqual([]);
    });

    it('queues one job per connection, and a queue that is down fails nobody', async () => {
        await enqueueConnectionSync('t1', ['c1', 'c2'], NOW);
        await enqueueTeardowns('t1', ['c3'], NOW);
        expect(mockEnqueue.mock.calls).toEqual([
            ['pm-calendar-sync-connection', { tenantId: 't1', connectionId: 'c1' }, { jobId: syncJobId('c1', NOW) }],
            ['pm-calendar-sync-connection', { tenantId: 't1', connectionId: 'c2' }, { jobId: syncJobId('c2', NOW) }],
            ['pm-calendar-teardown', { tenantId: 't1', connectionId: 'c3' }, { jobId: teardownJobId('c3', NOW) }],
        ]);
        mockEnqueue.mockRejectedValue(new Error('no Redis'));
        await expect(enqueueConnectionSync('t1', ['c1'], NOW)).resolves.toBeUndefined();
        await expect(enqueueTeardowns('t1', ['c1'], NOW)).resolves.toBeUndefined();
    });

    it('gathers one transaction into one deferred queueing, and nothing while the switch is closed or the change names nobody', () => {
        const ctx = makeRequestContext('EDITOR');
        const tx = () => ({}) as PrismaTx;
        delete process.env.PM_CALENDAR_SYNC;
        syncCalendars(tx(), ctx, 'workspace');
        expect(mockDefer).not.toHaveBeenCalled();

        process.env.PM_CALENDAR_SYNC = '1';
        const db = tx();
        syncCalendars(db, ctx, { userIds: [null, undefined] });
        expect(mockDefer).not.toHaveBeenCalled();
        syncCalendars(db, ctx, { userIds: ['u1', null] });
        syncCalendars(db, ctx, { workItemIds: ['w1'] });
        syncCalendars(db, ctx, 'workspace');
        expect(mockDefer).toHaveBeenCalledTimes(1);
    });
});

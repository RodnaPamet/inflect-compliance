/**
 * The modules' quarter-hour fan-out (Islestone module A18a): a job whose
 * deployment switch is closed is passed over before anything is read; open, it
 * is queued once for every workspace holding the module, with an id carrying
 * the quarter hour; a pass whose every enqueue failed is a failure.
 */
const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));
const mockHolding = jest.fn();
jest.mock('@/lib/server/module-grants.server', () => ({ __esModule: true, listWorkspacesHoldingModule: (...a: unknown[]) => mockHolding(...a) }));

import { runModuleQuarterHourDispatch } from '@/app-layer/jobs/module-quarter-hour-dispatch';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';

const before = process.env.PM_CALENDAR_SYNC;
const NOW = new Date('2026-12-22T10:07:00.000Z');

beforeEach(() => {
    jest.clearAllMocks();
    mockEnqueue.mockResolvedValue({ id: 'j' });
    mockHolding.mockResolvedValue({ tenantIds: ['t1', 't2'], truncated: false });
    process.env.PM_CALENDAR_SYNC = '1';
});
afterAll(() => {
    if (before === undefined) delete process.env.PM_CALENDAR_SYNC;
    else process.env.PM_CALENDAR_SYNC = before;
});

it('closed or unset: nothing read, nothing queued', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    expect(await runModuleQuarterHourDispatch(NOW)).toEqual({ enqueued: 0, failed: 0, workspaces: 0, truncated: [] });
    delete process.env.PM_CALENDAR_SYNC;
    await runModuleQuarterHourDispatch(NOW);
    expect(mockHolding).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
});

it('open: one job per workspace holding PM, the same id within a quarter hour and another after it', async () => {
    expect(await runModuleQuarterHourDispatch(NOW)).toEqual({ enqueued: 2, failed: 0, workspaces: 2, truncated: [] });
    expect(mockHolding.mock.calls).toEqual([['PM']]);
    await runModuleQuarterHourDispatch(new Date('2026-12-22T10:14:59.000Z'));
    await runModuleQuarterHourDispatch(new Date('2026-12-22T10:15:00.000Z'));
    const idsOf = (tenantId: string) => mockEnqueue.mock.calls.filter(([, data]) => data.tenantId === tenantId).map(([, , opts]) => opts.jobId as string);
    const [first, second, third] = idsOf('t1');
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect([...idsOf('t1'), ...idsOf('t2')].filter((id) => id.includes(':'))).toEqual([]);
    expect(new Set(mockEnqueue.mock.calls.map(([job]) => job))).toEqual(new Set(['pm-calendar-sync-dispatch']));
});

it('a pass that queued nothing it had to is a failure', async () => {
    mockEnqueue.mockRejectedValue(new Error('no queue'));
    await expect(runModuleQuarterHourDispatch(NOW)).rejects.toThrow(/all 2 enqueues failed/);
});

it('a quarter-hour job is a job of its module and no nightly one', () => {
    const wrong = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) =>
        Object.keys(m.quarterHourlyJobs ?? {}).filter((job) => !(m.jobs as readonly string[]).includes(job) || (m.nightlyJobs as readonly string[] | undefined)?.includes(job)),
    );
    expect(wrong).toEqual([]);
});

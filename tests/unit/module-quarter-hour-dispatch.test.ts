/**
 * The modules' quarter-hour fan-out (Islestone module A18a): a job whose
 * deployment switch is closed is passed over; open, it is queued once for every
 * workspace holding the module, with an id carrying the quarter hour; a pass
 * whose every enqueue failed is a failure. A job that waits on no switch (PM's
 * automation sweep, A35b) is queued either way.
 */
const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));
const mockHolding = jest.fn();
jest.mock('@/lib/server/module-grants.server', () => ({ __esModule: true, listWorkspacesHoldingModule: (...a: unknown[]) => mockHolding(...a) }));

import { runModuleQuarterHourDispatch } from '@/app-layer/jobs/module-quarter-hour-dispatch';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';

const before = process.env.PM_CALENDAR_SYNC;
const beforeComments = process.env.PM_EMAIL_COMMENTS;
const beforeKnowledge = process.env.PM_KNOWLEDGE;
const beforeReports = process.env.PM_STATUS_REPORT_SENDING;
const beforeExports = process.env.PM_WORKSPACE_EXPORT;
const NOW = new Date('2026-12-22T10:07:00.000Z');

beforeEach(() => {
    jest.clearAllMocks();
    mockEnqueue.mockResolvedValue({ id: 'j' });
    mockHolding.mockResolvedValue({ tenantIds: ['t1', 't2'], truncated: false });
    process.env.PM_CALENDAR_SYNC = '1';
    delete process.env.PM_EMAIL_COMMENTS;
    delete process.env.PM_KNOWLEDGE;
    delete process.env.PM_STATUS_REPORT_SENDING;
    delete process.env.PM_WORKSPACE_EXPORT;
});
afterAll(() => {
    if (beforeExports === undefined) delete process.env.PM_WORKSPACE_EXPORT;
    else process.env.PM_WORKSPACE_EXPORT = beforeExports;
    if (beforeReports === undefined) delete process.env.PM_STATUS_REPORT_SENDING;
    else process.env.PM_STATUS_REPORT_SENDING = beforeReports;
    if (beforeKnowledge === undefined) delete process.env.PM_KNOWLEDGE;
    else process.env.PM_KNOWLEDGE = beforeKnowledge;
    if (beforeComments === undefined) delete process.env.PM_EMAIL_COMMENTS;
    else process.env.PM_EMAIL_COMMENTS = beforeComments;
    if (before === undefined) delete process.env.PM_CALENDAR_SYNC;
    else process.env.PM_CALENDAR_SYNC = before;
});

const jobsQueued = () => mockEnqueue.mock.calls.map(([job, data]) => `${job} ${data.tenantId}`).sort();
const SWEEP = ['pm-access-cleanup t1', 'pm-access-cleanup t2', 'pm-automation-sweep t1', 'pm-automation-sweep t2', 'pm-checklist-record-send t1', 'pm-checklist-record-send t2', 'pm-delegate-session-sweep t1', 'pm-delegate-session-sweep t2', 'pm-webhook-upkeep t1', 'pm-webhook-upkeep t2'];

it('closed or unset: the job behind the switch is not queued, the ones that wait on none are', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    expect(await runModuleQuarterHourDispatch(NOW)).toEqual({ enqueued: 10, failed: 0, workspaces: 2, truncated: [] });
    expect(jobsQueued()).toEqual(SWEEP);
    mockEnqueue.mockClear();
    delete process.env.PM_CALENDAR_SYNC;
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual(SWEEP);
});

it('a workspace that holds no module gets nothing', async () => {
    mockHolding.mockResolvedValue({ tenantIds: [], truncated: false });
    expect(await runModuleQuarterHourDispatch(NOW)).toEqual({ enqueued: 0, failed: 0, workspaces: 0, truncated: [] });
    expect(mockEnqueue).not.toHaveBeenCalled();
});

it('open: one of each job per workspace holding PM, read once, the same id within a quarter hour and another after it', async () => {
    expect(await runModuleQuarterHourDispatch(NOW)).toEqual({ enqueued: 12, failed: 0, workspaces: 2, truncated: [] });
    expect(mockHolding.mock.calls).toEqual([['PM']]);
    await runModuleQuarterHourDispatch(new Date('2026-12-22T10:14:59.000Z'));
    await runModuleQuarterHourDispatch(new Date('2026-12-22T10:15:00.000Z'));
    const idsOf = (tenantId: string) => mockEnqueue.mock.calls.filter(([job, data]) => job === 'pm-calendar-sync-dispatch' && data.tenantId === tenantId).map(([, , opts]) => opts.jobId as string);
    const [first, second, third] = idsOf('t1');
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect([...idsOf('t1'), ...idsOf('t2')].filter((id) => id.includes(':'))).toEqual([]);
    expect(new Set(mockEnqueue.mock.calls.map(([job]) => job))).toEqual(new Set(['pm-calendar-sync-dispatch', 'pm-checklist-record-send', 'pm-automation-sweep', 'pm-delegate-session-sweep', 'pm-access-cleanup', 'pm-webhook-upkeep']));
    // Two jobs of one workspace in one quarter hour never share an id.
    expect(new Set(mockEnqueue.mock.calls.slice(0, 12).map(([, , opts]) => opts.jobId)).size).toBe(12);
});

it('comment by email open: its sweep joins, whatever calendar sync is (A38a)', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    process.env.PM_EMAIL_COMMENTS = '1';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual([...SWEEP, 'pm-comment-email-sweep t1', 'pm-comment-email-sweep t2'].sort());
});

it('the knowledge index open: its run joins; closed, nothing of it is queued (6.5b2)', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    process.env.PM_KNOWLEDGE = '1';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual([...SWEEP, 'pm-knowledge-index t1', 'pm-knowledge-index t2'].sort());
    mockEnqueue.mockClear();
    process.env.PM_KNOWLEDGE = '0';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual(SWEEP);
});

it('status report sending open: the drafts and the sendings join; closed, neither is queued (7.4c)', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    process.env.PM_STATUS_REPORT_SENDING = '1';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual([...SWEEP, 'pm-status-report-draft t1', 'pm-status-report-draft t2', 'pm-status-report-send t1', 'pm-status-report-send t2'].sort());
    mockEnqueue.mockClear();
    process.env.PM_STATUS_REPORT_SENDING = '0';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual(SWEEP);
});

it('exports open: those whose job was lost are asked for again; closed, no older worker is handed the job (8.3a)', async () => {
    process.env.PM_CALENDAR_SYNC = '0';
    process.env.PM_WORKSPACE_EXPORT = '1';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual([...SWEEP, 'pm-workspace-export t1', 'pm-workspace-export t2'].sort());
    mockEnqueue.mockClear();
    process.env.PM_WORKSPACE_EXPORT = '0';
    await runModuleQuarterHourDispatch(NOW);
    expect(jobsQueued()).toEqual(SWEEP);
});

it('a pass that queued nothing it had to is a failure', async () => {
    mockEnqueue.mockRejectedValue(new Error('no queue'));
    await expect(runModuleQuarterHourDispatch(NOW)).rejects.toThrow(/all 12 enqueues failed/);
});

it('a quarter-hour job is a job of its module and no nightly one', () => {
    const wrong = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) =>
        Object.keys(m.quarterHourlyJobs ?? {}).filter((job) => !(m.jobs as readonly string[]).includes(job) || (m.nightlyJobs as readonly string[] | undefined)?.includes(job)),
    );
    expect(wrong).toEqual([]);
});

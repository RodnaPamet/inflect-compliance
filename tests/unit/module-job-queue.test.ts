/**
 * The second queue for CRM and ERP jobs (Inflect Business P27) and the setting
 * that says which queues a worker serves. Off, everything goes to the one queue
 * and nothing more is asked of Redis than before.
 */
type Added = { queue: string; name: string; jobId?: string };
const mockAdded: Added[] = [];
const mockLooked: string[] = [];
const mockHeld: Record<string, { name: string; data: unknown }> = {};

jest.mock('bullmq', () => ({
    Queue: class {
        constructor(readonly name: string) {}
        on = jest.fn();
        close = jest.fn(async () => undefined);
        add = jest.fn(async (name: string, _data: unknown, options: { jobId?: string }) => {
            mockAdded.push({ queue: this.name, name, ...(options.jobId ? { jobId: options.jobId } : {}) });
            return { id: options.jobId ?? 'new', queueName: this.name };
        });
        getJob = jest.fn(async (id: string) => {
            mockLooked.push(`${this.name}/${id}`);
            const job = mockHeld[`${this.name}/${id}`];
            return job ? { id, queueName: this.name, ...job } : undefined;
        });
    },
}));
jest.mock('@/lib/redis', () => ({ createRedisClient: jest.fn(() => ({})) }));

import { closeQueue, enqueue } from '@/app-layer/jobs/queue';
import { MODULE_QUEUE_NAME, jobQueueFor, moduleQueueIsOn, workerQueuesFor } from '@/app-layer/jobs/queue-routing';
import { SCHEDULED_JOBS } from '@/app-layer/jobs/schedules';
import { findTenantJob } from '@/app-layer/jobs/tenant-job-lookup';
import { JOB_DEFAULTS, QUEUE_NAME, type JobName } from '@/app-layer/jobs/types';
import { heartbeatKeyOf, MODULE_WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_KEY } from '@/app-layer/jobs/worker-heartbeat';

const payload = { tenantId: 't1', outboxEventId: 'e1', entityType: 'ErpCutoverDomain', entityId: 'a1', policyRevision: 1 };

beforeEach(async () => {
    delete process.env.MODULE_JOB_QUEUE_ENABLED;
    await closeQueue();
    mockAdded.length = 0;
    mockLooked.length = 0;
    for (const key of Object.keys(mockHeld)) delete mockHeld[key];
});
afterAll(() => { delete process.env.MODULE_JOB_QUEUE_ENABLED; });

describe('where a job goes', () => {
    it('off, every job this build knows goes to the one queue', () => {
        const names = Object.keys(JOB_DEFAULTS);
        expect(names.length).toBeGreaterThan(50);
        expect(new Set(names.map((name) => jobQueueFor(name, false)))).toEqual(new Set([QUEUE_NAME]));
    });

    it('on, the CRM and ERP jobs and only those go to the second', () => {
        const names = Object.keys(JOB_DEFAULTS);
        const moved = names.filter((name) => jobQueueFor(name, true) === MODULE_QUEUE_NAME);
        expect(moved.length).toBeGreaterThan(5);
        expect(moved).toEqual(names.filter((name) => /^(crm|erp)-/.test(name)));
        expect(jobQueueFor('pm-anything', true)).toBe(QUEUE_NAME);
        expect(jobQueueFor('erpish', true)).toBe(QUEUE_NAME);
    });

    it('no schedule is a module job, so every schedule stays on the first queue', () => {
        expect(SCHEDULED_JOBS.filter((job) => jobQueueFor(job.name, true) !== QUEUE_NAME)).toEqual([]);
    });

    it.each([['1', true], [' TRUE ', true], ['0', false], ['yes', false], ['', false], [undefined, false]])('reads %j as %s', (value, on) => {
        expect(moduleQueueIsOn(value)).toBe(on);
    });
});

describe('which queues a worker serves', () => {
    it.each([
        [undefined, false, [QUEUE_NAME]],
        ['', false, [QUEUE_NAME]],
        [undefined, true, [QUEUE_NAME, MODULE_QUEUE_NAME]],
        ['main', true, [QUEUE_NAME]],
        ['modules', true, [MODULE_QUEUE_NAME]],
        ['modules', false, [MODULE_QUEUE_NAME]],
        ['all', false, [QUEUE_NAME, MODULE_QUEUE_NAME]],
    ])('%j with the second queue %s', (setting, on, queues) => {
        expect(workerQueuesFor(setting, on)).toEqual(queues);
    });

    it('refuses a word it does not know', () => {
        expect(() => workerQueuesFor('erp', true)).toThrow('WORKER_QUEUE is "erp"; it must be one of main, modules, all, or unset.');
    });

    it('keeps one heartbeat per queue, the first one unchanged', () => {
        expect(heartbeatKeyOf(QUEUE_NAME)).toBe(WORKER_HEARTBEAT_KEY);
        expect(heartbeatKeyOf(MODULE_QUEUE_NAME)).toBe(MODULE_WORKER_HEARTBEAT_KEY);
        expect(MODULE_WORKER_HEARTBEAT_KEY).not.toBe(WORKER_HEARTBEAT_KEY);
    });
});

describe('enqueue', () => {
    const name: JobName = 'erp-authority-check';

    it('off: the one queue, the same id, and no other question', async () => {
        await enqueue(name, payload, { jobId: 'module-event-e1' });
        expect(mockAdded).toEqual([{ queue: QUEUE_NAME, name, jobId: 'module-event-e1' }]);
        expect(mockLooked).toEqual([]);
    });

    it('on: the second queue with the same id, and other jobs where they were', async () => {
        process.env.MODULE_JOB_QUEUE_ENABLED = '1';
        await enqueue(name, payload, { jobId: 'module-event-e1' });
        await enqueue('health-check', { enqueuedAt: '2026-01-01T00:00:00.000Z' }, { jobId: 'h1' });
        expect(mockAdded).toEqual([
            { queue: MODULE_QUEUE_NAME, name, jobId: 'module-event-e1' },
            { queue: QUEUE_NAME, name: 'health-check', jobId: 'h1' },
        ]);
        expect(mockLooked).toEqual([`${QUEUE_NAME}/module-event-e1`]);
    });

    it('on: a job the first queue already holds is not added again', async () => {
        process.env.MODULE_JOB_QUEUE_ENABLED = '1';
        mockHeld[`${QUEUE_NAME}/module-event-e1`] = { name, data: payload };
        const job = await enqueue(name, payload, { jobId: 'module-event-e1' });
        expect(job).toMatchObject({ id: 'module-event-e1', queueName: QUEUE_NAME });
        expect(mockAdded).toEqual([]);
    });
});

describe('looking up a workspace\'s job', () => {
    const name: JobName = 'erp-authority-check';

    it('finds it in its own queue, or in the first one from before the switch', async () => {
        process.env.MODULE_JOB_QUEUE_ENABLED = '1';
        mockHeld[`${QUEUE_NAME}/old`] = { name, data: payload };
        mockHeld[`${MODULE_QUEUE_NAME}/new`] = { name, data: payload };
        expect(await findTenantJob('old', 't1', name)).toMatchObject({ queueName: QUEUE_NAME });
        expect(await findTenantJob('new', 't1', name)).toMatchObject({ queueName: MODULE_QUEUE_NAME });
        expect(await findTenantJob('new', 't2', name)).toBeNull();
    });

    it('off, asks the one queue once', async () => {
        expect(await findTenantJob('x', 't1', name)).toBeNull();
        expect(mockLooked).toEqual([`${QUEUE_NAME}/x`]);
    });
});

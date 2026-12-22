/**
 * The SCHEDULE trigger sweep over mocked reads: rules of one target and
 * tenant share one query whose window spans all of them, each rule fires only
 * for entities inside its own window, and a failed query, a throwing rule or
 * a rejected enqueue is logged without losing the rest.
 */
const mockRules = jest.fn();
const mockEvidence = jest.fn();
const mockExceptions = jest.fn();
const mockPlans = jest.fn();
const mockEnqueue = jest.fn();

jest.mock('@/lib/prisma', () => ({
    prisma: {
        automationRule: { findMany: (...a: unknown[]) => mockRules(...a) },
        evidence: { findMany: (...a: unknown[]) => mockEvidence(...a) },
        controlException: { findMany: (...a: unknown[]) => mockExceptions(...a) },
        controlTestPlan: { findMany: (...a: unknown[]) => mockPlans(...a) },
    },
}));
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: (...a: unknown[]) => mockEnqueue(...a),
}));

import { logger } from '@/lib/observability/logger';
import { runScheduleTriggerSweep } from '@/app-layer/jobs/schedule-trigger-sweep';

const NOW = new Date('2026-12-21T05:00:00.000Z');

function rule(id: string, target: string, offsetDays: number, tenantId = 't1') {
    return { id, tenantId, scheduleConfigJson: { kind: 'DATE_RELATIVE', target, offsetDays } };
}

type Logged = { err: Error; target?: string; ruleId?: string };

beforeEach(() => {
    mockEvidence.mockResolvedValue([]);
    mockExceptions.mockResolvedValue([]);
    mockPlans.mockResolvedValue([]);
    mockEnqueue.mockResolvedValue({ id: 'job' });
});

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

const firedFor = () =>
    mockEnqueue.mock.calls.map((c) => {
        const p = c[1] as { targetRuleId: string; event: { entityId: string } };
        return `${p.targetRuleId}:${p.event.entityId}`;
    });

describe('grouping and windows', () => {
    it('queries one window spanning every rule of a target and tenant, and fires each rule only inside its own', async () => {
        mockRules.mockResolvedValue([rule('r7', 'ControlTestPlan', 7), rule('r0', 'ControlTestPlan', 0), rule('r30', 'ControlTestPlan', 30)]);
        mockPlans.mockResolvedValue([
            { id: 'today', nextDueAt: new Date('2026-12-21T10:00:00Z') },
            { id: 'week', nextDueAt: new Date('2026-12-28T10:00:00Z') },
            { id: 'between', nextDueAt: new Date('2027-01-05T10:00:00Z') },
            { id: 'undated', nextDueAt: null },
        ]);
        const { firedCount } = await runScheduleTriggerSweep(NOW);
        expect(mockPlans).toHaveBeenCalledTimes(1);
        const where = (mockPlans.mock.calls[0][0] as { where: { tenantId: string; nextDueAt: { gte: Date; lt: Date } } }).where;
        expect(where.tenantId).toBe('t1');
        expect(where.nextDueAt).toEqual({ gte: new Date('2026-12-18T00:00:00Z'), lt: new Date('2027-01-21T00:00:00Z') });
        expect(firedFor()).toEqual(['r7:week', 'r0:today']);
        expect(firedCount).toBe(2);
        const event = (mockEnqueue.mock.calls[0][1] as { event: { stableKey: string; data: unknown } }).event;
        expect(event.stableKey).toBe('sched-r7-week-2026-12-28');
        expect(event.data).toEqual({ target: 'ControlTestPlan', dueAt: '2026-12-28T10:00:00.000Z', offsetDays: 7 });
    });

    it('warns when a group read hits its cap', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        mockRules.mockResolvedValue([rule('r', 'Evidence', 0)]);
        mockEvidence.mockResolvedValue(Array.from({ length: 2000 }, (_, i) => ({ id: `ev-${i}`, retentionUntil: null })));
        const { firedCount } = await runScheduleTriggerSweep(NOW);
        expect(firedCount).toBe(0);
        expect(warn).toHaveBeenCalledWith(
            'schedule-trigger-sweep: group query hit take cap — some due entities may be dropped this tick',
            { component: 'schedule-trigger-sweep', target: 'Evidence', tenantId: 't1', cap: 2000 },
        );
    });
});

describe('fault isolation', () => {
    it("skips a group whose read failed, naming the failure whether or not it is an Error", async () => {
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        mockRules.mockResolvedValue([rule('ev', 'Evidence', 0), rule('ex', 'ControlException', 0), rule('pl', 'ControlTestPlan', 0)]);
        mockEvidence.mockRejectedValue(new Error('evidence read failed'));
        mockExceptions.mockRejectedValue('exception read failed');
        mockPlans.mockResolvedValue([{ id: 'p1', nextDueAt: new Date('2026-12-21T08:00:00Z') }]);
        const { firedCount } = await runScheduleTriggerSweep(NOW);
        expect(firedCount).toBe(1);
        const logged = error.mock.calls.map((c) => c[1] as Logged);
        expect(logged.map((l) => [l.target, l.err.message])).toEqual([
            ['Evidence', 'evidence read failed'],
            ['ControlException', 'exception read failed'],
        ]);
        expect(logged[1].err).toBeInstanceOf(Error);
    });

    it('keeps processing the other rules when one throws while enqueuing', async () => {
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        mockRules.mockResolvedValue([rule('a', 'ControlTestPlan', 0), rule('b', 'ControlTestPlan', 0), rule('c', 'ControlTestPlan', 0)]);
        mockPlans.mockResolvedValue([{ id: 'p1', nextDueAt: new Date('2026-12-21T08:00:00Z') }]);
        mockEnqueue
            .mockImplementationOnce(() => {
                throw new Error('queue closed');
            })
            .mockImplementationOnce(() => {
                throw 'queue gone';
            });
        const { firedCount } = await runScheduleTriggerSweep(NOW);
        expect(firedCount).toBe(1);
        const logged = error.mock.calls.map((c) => c[1] as Logged);
        expect(logged.map((l) => [l.ruleId, l.err.message])).toEqual([
            ['a', 'queue closed'],
            ['b', 'queue gone'],
        ]);
    });

    it('counts a rejected enqueue as a failure without losing the others', async () => {
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        mockRules.mockResolvedValue([rule('r', 'ControlTestPlan', 0)]);
        mockPlans.mockResolvedValue([
            { id: 'p1', nextDueAt: new Date('2026-12-21T08:00:00Z') },
            { id: 'p2', nextDueAt: new Date('2026-12-21T09:00:00Z') },
            { id: 'p3', nextDueAt: new Date('2026-12-21T10:00:00Z') },
        ]);
        mockEnqueue.mockRejectedValueOnce(new Error('redis busy')).mockRejectedValueOnce('redis gone');
        const { firedCount } = await runScheduleTriggerSweep(NOW);
        expect(firedCount).toBe(1);
        const failures = error.mock.calls.filter((c) => c[0] === 'schedule-trigger-sweep: enqueue failed').map((c) => (c[1] as Logged).err.message);
        expect(failures).toEqual(['redis busy', 'redis gone']);
    });
});

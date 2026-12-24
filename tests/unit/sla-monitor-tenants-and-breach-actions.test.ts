/**
 * The automation execution watchdog: which tenants a run sweeps, how one
 * tenant's failure is counted without stopping the others, and how a breach
 * is judged and acted on (window of zero, a start time absent, an unsupported
 * breach action, NOTIFY_USER with no recipients, the stock message).
 */
const mockTenants = jest.fn();
const mockWithTenantDb = jest.fn();
const mockRecord = jest.fn();
const mockLogEvent = jest.fn();

jest.mock('@/lib/prisma', () => ({
    prisma: { tenant: { findMany: (...a: unknown[]) => mockTenants(...a) } },
}));
jest.mock('@/lib/db-context', () => ({
    withTenantDb: (...a: unknown[]) => mockWithTenantDb(...a),
}));
jest.mock('@/app-layer/automation', () => ({
    AutomationExecutionRepository: { recordCompletionIfRunning: (...a: unknown[]) => mockRecord(...a) },
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));

import { logger } from '@/lib/observability/logger';
import { stockNotificationText } from '@/lib/notifications/stock-notifications';
import { runSlaMonitorJob, sweepTenant } from '@/app-layer/jobs/sla-monitor';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const LONG_AGO = new Date('2026-12-21T09:00:00.000Z');

interface Exec {
    id: string;
    ruleId: string;
    startedAt: Date | null;
    createdAt: Date;
    rule: { id: string; slaWindowMinutes: number | null; slaBreachActionType: string | null; slaBreachConfigJson: unknown };
}

function exec(id: string, rule: Partial<Exec['rule']> = {}, over: Partial<Exec> = {}): Exec {
    return {
        id,
        ruleId: `rule-${id}`,
        startedAt: LONG_AGO,
        createdAt: LONG_AGO,
        rule: { id: `rule-${id}`, slaWindowMinutes: 60, slaBreachActionType: null, slaBreachConfigJson: null, ...rule },
        ...over,
    };
}

function db(executions: Exec[], members: string[] = ['u-maria']) {
    return {
        automationExecution: { findMany: jest.fn(async () => executions) },
        tenantMembership: { findMany: jest.fn(async () => members.map((userId) => ({ userId }))) },
        notification: { createMany: jest.fn(async () => ({ count: 1 })) },
    };
}

beforeEach(() => {
    mockRecord.mockResolvedValue(true);
    mockLogEvent.mockResolvedValue(undefined);
});

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

describe('runSlaMonitorJob', () => {
    it('sweeps every live tenant, and counts a tenant whose sweep throws as errored without stopping the rest', async () => {
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
        mockTenants.mockResolvedValue([{ id: 't1' }, { id: 't2' }, { id: 't3' }]);
        const live = db([exec('e1')]);
        mockWithTenantDb.mockImplementation(async (tenantId: string, fn: (d: unknown) => unknown) => {
            if (tenantId === 't2') throw new Error('connection lost');
            if (tenantId === 't3') throw 'timeout';
            return fn(live);
        });
        const { result, breachedCount } = await runSlaMonitorJob();
        expect(mockTenants).toHaveBeenCalledWith({ where: { deletedAt: null }, select: { id: true } });
        expect(breachedCount).toBe(1);
        expect(result).toMatchObject({
            jobName: 'sla-monitor',
            success: false,
            itemsScanned: 3,
            itemsActioned: 1,
            itemsSkipped: 2,
            details: { breached: 1, errored: 2 },
        });
        expect(error.mock.calls.map((c) => (c[1] as { error: string }).error)).toEqual(['connection lost', 'timeout']);
    });

    it('sweeps only the named tenant, at the given time, without listing tenants', async () => {
        const one = db([exec('e1')]);
        mockWithTenantDb.mockImplementation(async (_t: string, fn: (d: unknown) => unknown) => fn(one));
        const { result, breachedCount } = await runSlaMonitorJob({ tenantId: 't9', now: new Date('2026-12-21T09:30:00.000Z') });
        expect(mockTenants).not.toHaveBeenCalled();
        expect(mockWithTenantDb.mock.calls[0][0]).toBe('t9');
        expect(breachedCount).toBe(0);
        expect(result.success).toBe(true);
    });
});

describe('sweepTenant breach handling', () => {
    function run(executions: Exec[], members?: string[]) {
        const d = db(executions, members);
        mockWithTenantDb.mockImplementation(async (_t: string, fn: (x: unknown) => unknown) => fn(d));
        return { d, count: sweepTenant('t1', NOW) };
    }

    it('skips a rule whose window is zero and measures from creation when the start is absent', async () => {
        const { count } = run([exec('zero', { slaWindowMinutes: 0 }), exec('unstarted', {}, { startedAt: null })]);
        await expect(count).resolves.toBe(1);
        expect(mockRecord).toHaveBeenCalledTimes(1);
        expect(mockRecord.mock.calls[0][2]).toBe('unstarted');
    });

    it('warns that a non-NOTIFY_USER breach action was not executed, and still counts the breach', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { d, count } = run([exec('hook', { slaBreachActionType: 'WEBHOOK', slaBreachConfigJson: { url: 'https://example.test' } })]);
        await expect(count).resolves.toBe(1);
        expect(warn).toHaveBeenCalledWith('SLA breach action is not supported and was NOT executed', {
            component: 'sla-monitor',
            tenantId: 't1',
            ruleId: 'rule-hook',
            breachAction: 'WEBHOOK',
        });
        expect(d.notification.createMany).not.toHaveBeenCalled();
    });

    it('notifies nobody when the config names no list of users', async () => {
        const { d, count } = run([exec('n', { slaBreachActionType: 'NOTIFY_USER', slaBreachConfigJson: { userIds: 'u-maria' } })]);
        await expect(count).resolves.toBe(1);
        expect(d.notification.createMany).not.toHaveBeenCalled();
    });

    it("notifies the active recipients with the stock sentence when the rule carries no message", async () => {
        const { d, count } = run(
            [exec('n', { slaBreachActionType: 'NOTIFY_USER', slaBreachConfigJson: { userIds: ['u-maria', 'u-gone'] } })],
            ['u-maria'],
        );
        await expect(count).resolves.toBe(1);
        const data = (d.notification.createMany.mock.calls[0] as unknown as [{ data: { userId: string; message: string }[] }])[0].data;
        expect(data.map((n) => n.userId)).toEqual(['u-maria']);
        expect(data[0].message).toBe(stockNotificationText('AUTOMATION_SLA_BREACH', { minutes: 60 }));
    });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- standard test-mock pattern. */

/**
 * Unit tests for the SLA monitor sweep (Automation Epic 5).
 *
 * Covers: breached RUNNING executions are completed FAILED + audited; not-yet-
 * breached executions are skipped; a NOTIFY_USER breach action creates
 * notifications.
 */

const mockDb = {
    automationExecution: { findMany: jest.fn() },
    notification: { createMany: jest.fn() },
    // Breach recipients are membership-checked now, exactly as the executor's
    // notifyUser does. Notification.userId is a real FK, and sweepTenant runs
    // the whole loop in ONE transaction — so an unchecked stale id rolled back
    // every recordCompletion for the tenant, every five minutes, forever.
    tenantMembership: { findMany: jest.fn() },
} as any;

beforeEach(() => {
    // Default: requested recipients ARE active members, so tests that are not
    // about membership keep asserting what they were written to assert.
    // Resolved ONCE per tenant now (hoisted out of the breach loop to avoid an
    // N+1), so there is no userId filter to echo — return the ids the tests use.
    mockDb.tenantMembership.findMany.mockResolvedValue([
        { userId: 'u1' },
        { userId: 'u2' },
    ]);
});

jest.mock('@/lib/db-context', () => ({
    withTenantDb: jest.fn(async (_tid: string, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/automation', () => ({
    // The sweep settles through the RUNNING-only write (#5305); the default is
    // that it won the race, set per test below.
    AutomationExecutionRepository: { recordCompletionIfRunning: jest.fn() },
}));

jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));
// Spread the real module. A partial factory throws on every export it does not
// list, the moment that export is reached -- and a hand-rolled return value
// makes the ARGUMENT untestable besides, which is how a job's permission
// narrowing went unasserted in control-test-runner (#4397, #4388).
jest.mock('@/lib/permissions', () => ({
    ...jest.requireActual('@/lib/permissions'),
}));

import { sweepTenant } from '@/app-layer/jobs/sla-monitor';
import { AutomationExecutionRepository } from '@/app-layer/automation';
import { logEvent } from '@/app-layer/events/audit';

const repo = AutomationExecutionRepository as jest.Mocked<typeof AutomationExecutionRepository>;

beforeEach(() => {
    jest.clearAllMocks();
    repo.recordCompletionIfRunning.mockResolvedValue(true);
});

const NOW = new Date('2026-06-08T12:00:00.000Z');
const twoHoursAgo = new Date('2026-06-08T10:00:00.000Z');
const tenMinAgo = new Date('2026-06-08T11:50:00.000Z');

describe('sla-monitor sweepTenant', () => {
    it('completes a breached execution as FAILED and audits the breach', async () => {
        mockDb.automationExecution.findMany.mockResolvedValue([
            {
                id: 'exec-1',
                ruleId: 'rule-1',
                startedAt: twoHoursAgo,
                createdAt: twoHoursAgo,
                rule: { slaWindowMinutes: 60, slaBreachActionType: null, slaBreachConfigJson: null },
            },
        ]);

        const count = await sweepTenant('tenant-1', NOW);

        expect(count).toBe(1);
        expect(repo.recordCompletionIfRunning).toHaveBeenCalledWith(
            mockDb,
            expect.objectContaining({ tenantId: 'tenant-1' }),
            'exec-1',
            expect.objectContaining({
                status: 'FAILED',
                outcome: expect.objectContaining({ slaBreached: true }),
            }),
        );
        expect(logEvent).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({ action: 'AUTOMATION_SLA_BREACHED', entityId: 'exec-1' }),
        );
    });

    it('skips an execution still within its SLA window', async () => {
        mockDb.automationExecution.findMany.mockResolvedValue([
            {
                id: 'exec-2',
                ruleId: 'rule-2',
                startedAt: tenMinAgo,
                createdAt: tenMinAgo,
                rule: { slaWindowMinutes: 60, slaBreachActionType: null, slaBreachConfigJson: null },
            },
        ]);

        const count = await sweepTenant('tenant-1', NOW);

        expect(count).toBe(0);
        expect(repo.recordCompletionIfRunning).not.toHaveBeenCalled();
    });

    it('fires a NOTIFY_USER breach action as notifications', async () => {
        mockDb.automationExecution.findMany.mockResolvedValue([
            {
                id: 'exec-3',
                ruleId: 'rule-3',
                startedAt: twoHoursAgo,
                createdAt: twoHoursAgo,
                rule: {
                    slaWindowMinutes: 30,
                    slaBreachActionType: 'NOTIFY_USER',
                    slaBreachConfigJson: { userIds: ['u1', 'u2'], message: 'Breached!' },
                },
            },
        ]);

        await sweepTenant('tenant-1', NOW);

        expect(mockDb.notification.createMany).toHaveBeenCalledWith({
            data: [
                expect.objectContaining({ userId: 'u1', tenantId: 'tenant-1' }),
                expect.objectContaining({ userId: 'u2', tenantId: 'tenant-1' }),
            ],
        });
        // The rule names people by id; the roles that may not open the
        // workspace are left out of the members it is checked against.
        expect(mockDb.tenantMembership.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    tenantId: 'tenant-1',
                    status: 'ACTIVE',
                    role: { notIn: ['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'] },
                },
            }),
        );
    });

    it('an execution that settled SUCCEEDED after the read is neither audited nor notified as breached (#5305)', async () => {
        mockDb.automationExecution.findMany.mockResolvedValue([
            {
                id: 'exec-4',
                ruleId: 'rule-4',
                startedAt: twoHoursAgo,
                createdAt: twoHoursAgo,
                rule: {
                    slaWindowMinutes: 30,
                    slaBreachActionType: 'NOTIFY_USER',
                    slaBreachConfigJson: { userIds: ['u1'], message: 'Breached!' },
                },
            },
        ]);
        // The dispatcher committed SUCCEEDED between the sweep's read and its
        // write, so the RUNNING-only write settles nothing.
        repo.recordCompletionIfRunning.mockResolvedValue(false);

        const count = await sweepTenant('tenant-1', NOW);

        expect(count).toBe(0);
        expect(logEvent).not.toHaveBeenCalled();
        expect(mockDb.notification.createMany).not.toHaveBeenCalled();
    });
});

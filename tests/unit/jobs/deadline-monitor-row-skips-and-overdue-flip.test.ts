/**
 * The deadline monitor over a mocked Prisma client: each scanner skips a row
 * with no date or outside every window, words an overdue row its own way and
 * leaves an unknown owner unset; the treatment-plan flip writes an audit row
 * only for a plan it actually moved; windows with no week-long one fall back
 * to seven days for URGENT.
 */
jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_n: string, fn: () => Promise<unknown>) => fn()),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/lib/server/module-grants.server', () => ({
    keepRowsOfHeldModules: async <T,>(rows: readonly T[]) => [...rows],
}));

const mockAppendAuditEntry = jest.fn();
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => mockAppendAuditEntry(...a),
    }),
);

type Row = Record<string, unknown>;
const mockRows: Record<string, Row[]> = {};
const mockTransitionCandidates: Row[] = [];
const mockUpdateCounts: number[] = [];

type Range = { gte?: Date; lt?: Date };
/** Rows on the side of `now` the scanner asked for; a row with no date goes with the overdue read. */
function mockSide(model: string, field: string) {
    return async (args: { where: Record<string, Range> }) => {
        const range = args.where[field];
        return (mockRows[model] ?? []).filter((r) => {
            const d = r[field];
            if (!(d instanceof Date)) return range.lt !== undefined;
            return range.lt !== undefined ? d < range.lt : d >= (range.gte as Date);
        });
    };
}

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: {
        control: { findMany: mockSide('control', 'nextDueAt') },
        policy: { findMany: mockSide('policy', 'nextReviewAt') },
        task: { findMany: mockSide('task', 'dueAt') },
        risk: { findMany: mockSide('risk', 'nextReviewAt') },
        controlTestPlan: { findMany: mockSide('controlTestPlan', 'nextDueAt') },
        treatmentMilestone: { findMany: mockSide('treatmentMilestone', 'dueDate') },
        riskTreatmentPlan: {
            findMany: async (args: { select: Record<string, unknown>; where: Record<string, Range> }) =>
                args.select.risk ? mockSide('riskTreatmentPlan', 'targetDate')(args) : mockTransitionCandidates,
            updateMany: async () => ({ count: mockUpdateCounts.shift() ?? 1 }),
        },
    },
}));

import { strictMock } from '../../helpers/strict-mock';
import { classifyUrgency, runDeadlineMonitor } from '@/app-layer/jobs/deadline-monitor';

const NOW = new Date('2026-06-01T00:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const T = 'tenant-1';

beforeEach(() => {
    jest.clearAllMocks();
    for (const k of Object.keys(mockRows)) delete mockRows[k];
    mockTransitionCandidates.length = 0;
    mockUpdateCounts.length = 0;
    mockAppendAuditEntry.mockResolvedValue(undefined);
});

describe('classifyUrgency', () => {
    it('treats seven days as urgent when no window is a week or shorter', () => {
        expect(classifyUrgency(day(6), NOW, [30, 14])).toEqual({ urgency: 'URGENT', daysRemaining: 6 });
        expect(classifyUrgency(day(10), NOW, [30, 14])).toEqual({ urgency: 'UPCOMING', daysRemaining: 10 });
    });
});

describe('runDeadlineMonitor — scanners', () => {
    it('skips rows with no date, no tenant or a date beyond every window', async () => {
        mockRows.control = [
            { id: 'c-none', tenantId: T, name: 'n', nextDueAt: null, ownerUserId: null },
            { id: 'c-notenant', tenantId: null, name: 'n', nextDueAt: day(-2), ownerUserId: null },
            { id: 'c-far', tenantId: T, name: 'n', nextDueAt: day(200), ownerUserId: null },
        ];
        mockRows.policy = [
            { id: 'p-none', tenantId: T, title: 't', nextReviewAt: null, ownerUserId: null },
            { id: 'p-far', tenantId: T, title: 't', nextReviewAt: day(200), ownerUserId: null },
        ];
        mockRows.task = [
            { id: 't-none', tenantId: T, title: 't', dueAt: null, assigneeUserId: null, sourceModule: null },
            { id: 't-far', tenantId: T, title: 't', dueAt: day(200), assigneeUserId: null, sourceModule: null },
        ];
        mockRows.risk = [
            { id: 'r-none', tenantId: T, title: 't', nextReviewAt: null, ownerUserId: null },
            { id: 'r-far', tenantId: T, title: 't', nextReviewAt: day(200), ownerUserId: null },
        ];
        mockRows.controlTestPlan = [
            { id: 'tp-none', tenantId: T, name: 't', nextDueAt: null, ownerUserId: null, controlId: 'c' },
            { id: 'tp-far', tenantId: T, name: 't', nextDueAt: day(200), ownerUserId: null, controlId: 'c' },
        ];
        mockRows.riskTreatmentPlan = [
            { id: 'rtp-none', tenantId: T, riskId: 'r', ownerUserId: 'u', targetDate: null, risk: null },
            { id: 'rtp-far', tenantId: T, riskId: 'r', ownerUserId: 'u', targetDate: day(200), risk: null },
        ];
        mockRows.treatmentMilestone = [
            { id: 'm-none', tenantId: T, title: 't', dueDate: null, treatmentPlan: null },
            { id: 'm-far', tenantId: T, title: 't', dueDate: day(200), treatmentPlan: null },
        ];
        const { items, result } = await runDeadlineMonitor({ now: NOW, tenantId: T });
        expect(items).toEqual([]);
        expect(result.itemsScanned).toBe(0);
    });

    it('words overdue rows per source and leaves an unknown owner unset', async () => {
        mockRows.policy = [{ id: 'p1', tenantId: T, title: 'Access policy', nextReviewAt: day(-3), ownerUserId: null }];
        mockRows.task = [{ id: 't1', tenantId: T, title: 'Rotate keys', dueAt: day(-1), assigneeUserId: 'u-maria', sourceModule: null }];
        mockRows.risk = [
            { id: 'r1', tenantId: T, title: 'Supplier', nextReviewAt: day(-2), ownerUserId: null },
            { id: 'r2', tenantId: T, title: 'Flood', nextReviewAt: day(4), ownerUserId: 'u-petar' },
        ];
        mockRows.controlTestPlan = [{ id: 'tp1', tenantId: T, name: 'Quarterly test', nextDueAt: day(-5), ownerUserId: null, controlId: 'c' }];
        mockRows.riskTreatmentPlan = [
            { id: 'rtp1', tenantId: T, riskId: 'r', ownerUserId: 'u-elena', targetDate: day(3), risk: { title: 'Phishing' } },
            { id: 'rtp2', tenantId: T, riskId: 'r', ownerUserId: 'u-elena', targetDate: day(5), risk: null },
        ];
        mockRows.treatmentMilestone = [
            { id: 'm1', tenantId: T, title: 'Train staff', dueDate: day(2), treatmentPlan: null },
        ];
        const { items } = await runDeadlineMonitor({ now: NOW });
        const byId = Object.fromEntries(items.map((i) => [i.entityId, i]));
        expect(byId.p1).toMatchObject({ reason: 'Policy review overdue by 3 day(s)', ownerUserId: undefined });
        expect(byId.t1).toMatchObject({ reason: 'Task overdue by 1 day(s)', ownerUserId: 'u-maria' });
        expect(byId.r1).toMatchObject({ reason: 'Risk review overdue by 2 day(s)', ownerUserId: undefined });
        expect(byId.r2).toMatchObject({ reason: 'Risk review due in 4 day(s)', ownerUserId: 'u-petar' });
        expect(byId.tp1).toMatchObject({ reason: 'Test plan overdue by 5 day(s)', ownerUserId: undefined });
        expect(byId.rtp1.name).toBe('Phishing');
        expect(byId.rtp2.name).toBe('(unnamed risk)');
        expect(byId.m1).toMatchObject({ reason: 'Milestone due in 2 day(s)', ownerUserId: undefined });
        expect(items[0].urgency).toBe('OVERDUE');
    });

    it('runs with no options at all', async () => {
        const { items, result } = await runDeadlineMonitor();
        expect(items).toEqual([]);
        expect(result.success).toBe(true);
    });
});

describe('runDeadlineMonitor — treatment plans past their target', () => {
    it('audits only the plans it moved to OVERDUE', async () => {
        mockTransitionCandidates.push(
            { id: 'moved', tenantId: T, riskId: 'r1', ownerUserId: 'u', targetDate: day(-4) },
            { id: 'raced', tenantId: T, riskId: 'r2', ownerUserId: 'u', targetDate: day(-4) },
            { id: 'undated', tenantId: T, riskId: 'r3', ownerUserId: 'u', targetDate: null },
        );
        mockUpdateCounts.push(1, 0, 1);
        await runDeadlineMonitor({ now: NOW, tenantId: T });
        expect(mockAppendAuditEntry).toHaveBeenCalledTimes(2);
        const afters = mockAppendAuditEntry.mock.calls.map(
            (c) => [c[0].entityId, c[0].detailsJson.after.targetDateIso],
        );
        expect(afters).toEqual([
            ['moved', day(-4).toISOString()],
            ['undated', null],
        ]);
    });
});

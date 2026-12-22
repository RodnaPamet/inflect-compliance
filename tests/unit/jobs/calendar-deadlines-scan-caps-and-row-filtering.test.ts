/**
 * The calendar deadline monitor's four scanners: a scan that hits its cap is
 * reported as capped for the tenant-wide sweep and for one tenant, a row with
 * no date or outside every window is skipped, and each source words OVERDUE and
 * not-yet-due deadlines its own way.
 */
jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_n: string, fn: () => Promise<unknown>) => fn()),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));

const mockCycles = jest.fn();
const mockVendorDocs = jest.fn();
const mockFindings = jest.fn();
const mockRequests = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: {
        auditCycle: { findMany: (...a: unknown[]) => mockCycles(...a) },
        vendorDocument: { findMany: (...a: unknown[]) => mockVendorDocs(...a) },
        finding: { findMany: (...a: unknown[]) => mockFindings(...a) },
        auditEvidenceRequest: { findMany: (...a: unknown[]) => mockRequests(...a) },
    },
}));

import { runCalendarDeadlineMonitor } from '@/app-layer/jobs/calendar-deadlines';

const NOW = new Date('2026-06-01T00:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const CAP = 5000;

function cappedRows<T>(row: T): T[] {
    return Array.from({ length: CAP }, () => row);
}

beforeEach(() => {
    jest.clearAllMocks();
    mockCycles.mockResolvedValue([]);
    mockVendorDocs.mockResolvedValue([]);
    mockFindings.mockResolvedValue([]);
    mockRequests.mockResolvedValue([]);
});

describe('scan caps', () => {
    function capEverySource() {
        mockCycles.mockResolvedValue(cappedRows({ id: 'c', tenantId: 't', name: 'n', frameworkKey: 'ISO', periodEndAt: null, createdByUserId: 'u' }));
        mockVendorDocs.mockResolvedValue(cappedRows({ id: 'd', tenantId: 't', type: 'SOC2', validTo: null, vendor: { name: 'v', ownerUserId: null } }));
        mockFindings.mockResolvedValue(cappedRows({ id: 'f', tenantId: 't', title: 'x', dueDate: null, assigneeUserId: null }));
        mockRequests.mockResolvedValue(cappedRows({ id: 'r', tenantId: 't', number: 1, title: 'x', dueDate: null, requesters: [], requestees: [] }));
    }

    it('names every capped source and skips rows without a date, on the tenant-wide sweep', async () => {
        capEverySource();
        const r = await runCalendarDeadlineMonitor({ now: NOW });
        expect(r.cappedSources).toEqual(['AUDIT_CYCLE', 'VENDOR_DOCUMENT', 'FINDING', 'AUDIT_EVIDENCE_REQUEST']);
        expect(r.items).toEqual([]);
        expect(r.scanned).toBe(4 * CAP);
        expect(r.skipped).toBe(4 * CAP);
        expect(mockWarn).toHaveBeenCalledTimes(4);
        for (const call of mockWarn.mock.calls) {
            expect(call[1]).toMatchObject({ cap: CAP, tenantId: 'all' });
        }
    });

    it('reports the tenant it was asked for when a tenant scan is capped', async () => {
        capEverySource();
        await runCalendarDeadlineMonitor({ now: NOW, tenantId: 'tenant-9' });
        const sources = mockWarn.mock.calls.map((c) => (c[1] as { source: string }).source);
        expect(sources).toEqual(['AUDIT_CYCLE', 'VENDOR_DOCUMENT', 'FINDING', 'AUDIT_EVIDENCE_REQUEST']);
        for (const call of mockWarn.mock.calls) {
            expect((call[1] as { tenantId: string }).tenantId).toBe('tenant-9');
        }
        expect(mockCycles.mock.calls[0][0].where.tenantId).toBe('tenant-9');
    });
});

describe('row classification', () => {
    it('words an upcoming audit cycle and an overdue vendor document and finding', async () => {
        mockCycles.mockResolvedValue([
            { id: 'c1', tenantId: 't', name: 'FY26', frameworkKey: 'ISO27001', periodEndAt: day(5), createdByUserId: 'u-maria' },
        ]);
        mockVendorDocs.mockResolvedValue([
            { id: 'd1', tenantId: 't', type: 'SOC2', validTo: day(-3), vendor: { name: 'Acme', ownerUserId: null } },
            { id: 'd2', tenantId: 't', type: 'ISO', validTo: day(90), vendor: { name: 'Acme', ownerUserId: 'u-petar' } },
        ]);
        mockFindings.mockResolvedValue([
            { id: 'f1', tenantId: 't', title: 'Weak MFA', dueDate: day(-1), assigneeUserId: 'u-elena' },
        ]);
        const r = await runCalendarDeadlineMonitor({ now: NOW, windows: [30, 7, 1] });
        const byId = Object.fromEntries(r.items.map((i) => [i.entityId, i]));
        expect(byId.c1).toMatchObject({ reason: 'Audit cycle period ending', urgency: 'URGENT' });
        expect(byId.d1).toMatchObject({ reason: 'Vendor document expired', urgency: 'OVERDUE', ownerUserId: undefined });
        expect(byId.d2).toBeUndefined();
        expect(byId.f1).toMatchObject({ reason: 'Finding overdue', ownerUserId: 'u-elena' });
        expect(r.skipped).toBe(1);
    });

    it('emits a due evidence request once per person, and skips one outside every window', async () => {
        mockRequests.mockResolvedValue([
            {
                id: 'r1', tenantId: 't', number: 4, title: 'Access list', dueDate: day(10),
                requesters: [{ userId: 'u-georgi' }], requestees: [{ userId: 'u-maria' }, { userId: 'u-georgi' }],
            },
            { id: 'r2', tenantId: 't', number: 5, title: 'Later', dueDate: day(120), requesters: [], requestees: [] },
        ]);
        const r = await runCalendarDeadlineMonitor({ now: NOW });
        expect(r.items.map((i) => [i.ownerUserId, i.reason])).toEqual([
            ['u-georgi', 'Evidence request due'],
            ['u-maria', 'Evidence request due'],
        ]);
        expect(r.byEntity.AUDIT_EVIDENCE_REQUEST).toBe(2);
        expect(r.scanned).toBe(2);
        expect(r.skipped).toBe(1);
    });

    it('runs with no options at all', async () => {
        const r = await runCalendarDeadlineMonitor();
        expect(r).toMatchObject({ items: [], scanned: 0, skipped: 0, cappedSources: [] });
    });
});

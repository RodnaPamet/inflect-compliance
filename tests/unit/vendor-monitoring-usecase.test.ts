/**
 * The vendor monitor's decisions, one at a time, against a mocked database.
 *
 * The integration suite runs the monitor end to end on vendors that carry a
 * domain, a monitor row and named reports. These cases pin what it decides
 * at the edges: where the domain comes from, a monitor that has to be made,
 * a report with no type, a coverage gap with no Type 2 report at all, the
 * providers called when no signal is handed in, a refused TLS fetch, and the
 * read surface's provider labels.
 */
import { makeRequestContext } from '../helpers/make-context';

const mockEnv: Record<string, string | undefined> = {};
jest.mock('@/env', () => ({ env: mockEnv }));

const mockDb = {
    vendor: { findFirst: jest.fn(), update: jest.fn() },
    vendorMonitor: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), upsert: jest.fn() },
    vendorDocExtraction: { findMany: jest.fn() },
    finding: { findMany: jest.fn() },
    tenant: { findUnique: jest.fn() },
    vendorDocument: { findMany: jest.fn() },
    vendorPostureEvent: { createMany: jest.fn(), findMany: jest.fn() },
    notification: { createMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));

const mockCreateFinding = jest.fn();
jest.mock('@/app-layer/usecases/finding', () => ({
    createFinding: (...a: unknown[]) => mockCreateFinding(...a),
}));

jest.mock('@/app-layer/notifications/tenant-link', () => ({
    resolveTenantSlugForLinks: async () => 'acme',
    tenantPageLink: (slug: string | null, path: string) => (slug ? `/t/${slug}${path}` : null),
}));

const mockBreachCheck = jest.fn();
const mockGetBreachProvider = jest.fn();
jest.mock('@/app-layer/services/vendor-monitoring/breach-provider', () => ({
    getBreachProvider: (...a: unknown[]) => mockGetBreachProvider(...a),
}));

const mockTlsGrade = jest.fn();
const mockGetTlsProvider = jest.fn();
jest.mock('@/app-layer/services/vendor-monitoring/tls-provider', () => ({
    getTlsProvider: (...a: unknown[]) => mockGetTlsProvider(...a),
}));

const mockRecordTlsFetch = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordVendorTlsFetch: (...a: unknown[]) => mockRecordTlsFetch(...a),
}));

import {
    runVendorMonitor,
    getVendorPosture,
    updateVendorMonitor,
    VENDOR_REPORT_COVERAGE_GAP_KIND,
} from '@/app-layer/usecases/vendor-monitoring';
import { NotFoundError } from '@/lib/errors/types';

const NOW = new Date('2026-06-15T12:00:00.000Z');
const ctx = makeRequestContext('ADMIN');

function vendor(overrides: Record<string, unknown> = {}) {
    return {
        id: 'v-1', name: 'Acme Hosting', domain: null, websiteUrl: null,
        ownerUserId: 'owner-1', nextReviewAt: null, status: 'ACTIVE',
        ...overrides,
    };
}

function monitor(overrides: Record<string, unknown> = {}) {
    return {
        enabled: true, checkAttestation: false, checkBreach: false, checkTls: false,
        materializeFindings: false, tlsGrade: null, breachLastSeenAt: null,
        ...overrides,
    };
}

/** Every posture event as the monitor wrote it, in order. */
function writtenEvents(): Array<Record<string, unknown>> {
    return mockDb.vendorPostureEvent.createMany.mock.calls.map((c) => c[0].data[0]);
}

beforeEach(() => {
    jest.clearAllMocks();
    for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    mockDb.vendor.findFirst.mockResolvedValue(vendor());
    mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor());
    mockDb.vendorMonitor.create.mockImplementation(async ({ data }) => monitor({ ...data }));
    mockDb.vendorDocExtraction.findMany.mockResolvedValue([]);
    mockDb.finding.findMany.mockResolvedValue([]);
    mockDb.tenant.findUnique.mockResolvedValue({ financialYearEndMonth: 12, financialYearEndDay: 31 });
    mockDb.vendorDocument.findMany.mockResolvedValue([]);
    mockDb.vendorPostureEvent.createMany.mockResolvedValue({ count: 1 });
    mockDb.vendorPostureEvent.findMany.mockResolvedValue([]);
    mockDb.notification.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
    mockGetBreachProvider.mockReturnValue({ check: mockBreachCheck });
    mockGetTlsProvider.mockReturnValue({ grade: mockTlsGrade });
    mockCreateFinding.mockImplementation(async (_c, input) => ({ id: `finding:${input.sourceRef}` }));
});

describe('runVendorMonitor: what it reads first', () => {
    it('refuses a vendor the workspace does not hold', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(null);
        await expect(runVendorMonitor(ctx, { vendorId: 'v-missing', now: NOW })).rejects.toBeInstanceOf(NotFoundError);
        expect(mockDb.vendorMonitor.findUnique).not.toHaveBeenCalled();
    });

    it('makes the monitor row for a vendor that has none, and runs it', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(null);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(mockDb.vendorMonitor.create).toHaveBeenCalledWith({ data: { tenantId: ctx.tenantId, vendorId: 'v-1' } });
        expect(res.ran).toBe(true);
    });

    it('does nothing for a monitor that is switched off, and keeps the grade it last read', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ enabled: false, tlsGrade: 'B' }));
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(res).toEqual({
            vendorId: 'v-1', ran: false, attestationStatus: 'OK', reportCoverage: 'NOT_APPLICABLE',
            breachDetected: false, tlsGrade: 'B', reassessmentTriggered: false,
            eventsCreated: 0, findingsCreated: 0, notified: 0,
        });
        expect(mockDb.vendorMonitor.update).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('runs on today when no time is named', async () => {
        const before = Date.now();
        await runVendorMonitor(ctx, { vendorId: 'v-1' });
        const lastRunAt: Date = mockDb.vendorMonitor.update.mock.calls[0][0].data.lastRunAt;
        expect(lastRunAt.getTime()).toBeGreaterThanOrEqual(before);
    });
});

describe('runVendorMonitor: where the domain comes from', () => {
    it('takes the host of the website address, without its www, when no domain is recorded', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ websiteUrl: 'https://WWW.Acme-Hosting.example/about' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true }));
        mockBreachCheck.mockResolvedValue({ source: 'stub', breached: false, breaches: [] });
        await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(mockBreachCheck).toHaveBeenCalledWith('acme-hosting.example');
    });

    it('checks nothing outside when the website address does not parse', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ websiteUrl: 'not a url' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true, checkTls: true }));
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(mockGetBreachProvider).not.toHaveBeenCalled();
        expect(mockGetTlsProvider).not.toHaveBeenCalled();
        expect(res.breachDetected).toBe(false);
        expect(res.tlsGrade).toBeNull();
    });

    it('checks nothing outside when the vendor has neither a domain nor a website', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true, checkTls: true }));
        await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(mockGetBreachProvider).not.toHaveBeenCalled();
        expect(mockGetTlsProvider).not.toHaveBeenCalled();
    });
});

describe('runVendorMonitor: attestations', () => {
    it('names an expired report with no type as an attestation, and triggers the reassessment', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true, materializeFindings: true }));
        mockDb.vendorDocExtraction.findMany.mockResolvedValue([
            { id: 'ex-1', reportType: null, auditPeriodEnd: new Date('2026-03-31T00:00:00.000Z') },
        ]);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });

        expect(res.attestationStatus).toBe('EXPIRED');
        expect(res.reassessmentTriggered).toBe(true);
        const [expired, reassess] = writtenEvents();
        expect(expired.eventType).toBe('ATTESTATION_EXPIRED');
        expect(expired.summary).toBe('Attestation expired (period ended 2026-03-31) — assessment is stale');
        expect(mockCreateFinding).toHaveBeenCalledWith(ctx, expect.objectContaining({
            description: expect.stringMatching(/^Attestation for vendor "Acme Hosting" expired \(period ended 2026-03-31\)/),
        }));
        // The finding is named on its event; the reassessment event carries none.
        expect(expired.createdFindingId).toBe('finding:v-1:ex-1');
        expect(reassess.eventType).toBe('REASSESSMENT_TRIGGERED');
        expect(reassess.createdFindingId).toBeNull();
        expect(mockDb.vendor.update).toHaveBeenCalledWith({ where: { id: 'v-1' }, data: { nextReviewAt: NOW } });
        expect(mockDb.vendorMonitor.update.mock.calls[0][0].data.attestationExpiresAt).toEqual(new Date('2026-03-31T00:00:00.000Z'));
    });

    it('records a report about to expire, by its type, and does not trigger a reassessment', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true }));
        mockDb.vendorDocExtraction.findMany.mockResolvedValue([
            { id: 'ex-2', reportType: 'SOC 2 Type 2', auditPeriodEnd: new Date('2026-07-01T00:00:00.000Z') },
        ]);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(res.attestationStatus).toBe('EXPIRING');
        expect(res.reassessmentTriggered).toBe(false);
        expect(writtenEvents()).toEqual([expect.objectContaining({
            eventType: 'ATTESTATION_EXPIRING',
            severity: 'LOW',
            summary: 'SOC 2 Type 2 expires 2026-07-01 (within 30 days)',
            fingerprint: 'attestation-expiring:v-1:ex-2:2026-07-01',
        })]);
        expect(mockDb.vendor.update).not.toHaveBeenCalled();
    });

    it('calls a report about to expire with no type an attestation', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true }));
        mockDb.vendorDocExtraction.findMany.mockResolvedValue([
            { id: 'ex-3', reportType: null, auditPeriodEnd: new Date('2026-07-01T00:00:00.000Z') },
        ]);
        await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(writtenEvents()[0].summary).toBe('Attestation expires 2026-07-01 (within 30 days)');
    });
});

describe('runVendorMonitor: SOC 1 report coverage', () => {
    it('raises a HIGH gap when no Type 2 report reaches the year, with no covered-until day', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true, materializeFindings: true }));
        mockDb.vendorDocument.findMany.mockResolvedValue([
            // A Type 1 report has no bearing on Type 2 coverage, whatever its period.
            { id: 'doc-t1', type: 'SOC1_TYPE1', validFrom: null, validTo: new Date('2025-12-31T00:00:00.000Z'), extractions: [] },
        ]);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });

        expect(res.reportCoverage).toBe('NO_TYPE2');
        const [gap] = writtenEvents();
        expect(gap).toEqual(expect.objectContaining({
            eventType: 'REPORT_COVERAGE_GAP',
            severity: 'HIGH',
            summary: 'No SOC 1 Type 2 report covers the financial year ending 2025-12-31',
            fingerprint: 'report-coverage:v-1:2025-12-31:NO_TYPE2:none',
            createdFindingId: 'finding:report-coverage:v-1:2025-12-31',
        }));
        expect(gap.detailsJson).toEqual(expect.objectContaining({ yearStart: '2025-01-01', coveredUntil: null }));
        expect(mockCreateFinding).toHaveBeenCalledWith(ctx, expect.objectContaining({
            sourceKind: VENDOR_REPORT_COVERAGE_GAP_KIND,
            severity: 'HIGH',
        }));
        // A coverage gap is not a reason to reassess or to tell the owner.
        expect(res.reassessmentTriggered).toBe(false);
        expect(mockDb.notification.createMany).not.toHaveBeenCalled();
    });

    it('reads a report period from its newest extraction when none was typed, and leaves a report with neither undated', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true }));
        mockDb.vendorDocument.findMany.mockResolvedValue([
            {
                id: 'doc-t2', type: 'SOC1_TYPE2', validFrom: null, validTo: null,
                extractions: [{ auditPeriodStart: new Date('2025-01-01T00:00:00.000Z'), auditPeriodEnd: new Date('2025-09-30T00:00:00.000Z') }],
            },
            { id: 'doc-undated', type: 'BRIDGE_LETTER', validFrom: null, validTo: null, extractions: [] },
        ]);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(res.reportCoverage).toBe('GAP');
        const [gap] = writtenEvents();
        expect(gap.summary).toBe('SOC 1 report coverage ends 2025-09-30, 92 days before the financial year end 2025-12-31');
        expect(gap.detailsJson).toEqual(expect.objectContaining({
            governingReportId: 'doc-t2',
            coveredUntil: '2025-09-30',
            reportsWithoutPeriod: 1,
        }));
    });

    it('does not measure coverage for a workspace with no financial year end', async () => {
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkAttestation: true }));
        mockDb.tenant.findUnique.mockResolvedValue(null);
        mockDb.vendorDocument.findMany.mockResolvedValue([
            { id: 'doc-t2', type: 'SOC1_TYPE2', validFrom: new Date('2025-01-01T00:00:00.000Z'), validTo: null, extractions: [] },
        ]);
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });
        expect(res.reportCoverage).toBe('NOT_MEASURED');
        expect(writtenEvents()).toEqual([]);
    });
});

describe('runVendorMonitor: breach intelligence', () => {
    it('asks the configured provider when no signal is handed in, and lists no names when the feed gave none', async () => {
        mockEnv.VENDOR_MONITOR_BREACH_PROVIDER = 'hibp-domain';
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: '  Acme.example ' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true, materializeFindings: true }));
        mockBreachCheck.mockResolvedValue({
            source: 'hibp-domain', breached: true, latestBreachAt: '2026-05-01T00:00:00.000Z', breaches: [],
        });
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });

        expect(mockGetBreachProvider).toHaveBeenCalledWith('hibp-domain');
        expect(mockBreachCheck).toHaveBeenCalledWith('acme.example');
        expect(res.breachDetected).toBe(true);
        expect(mockCreateFinding).toHaveBeenCalledWith(ctx, expect.objectContaining({
            description: 'Vendor "Acme Hosting" (acme.example) appeared in a monitored breach feed with a breach dated 2026-05-01. Re-assess the vendor\'s posture and containment.',
        }));
        const update = mockDb.vendorMonitor.update.mock.calls[0][0].data;
        expect(update.breachLastSeenAt).toEqual(new Date('2026-05-01T00:00:00.000Z'));
        expect(update.breachCount).toEqual({ increment: 1 });
        expect(res.notified).toBe(1);
        expect(mockDb.notification.createMany.mock.calls[0][0].data[0]).toEqual(expect.objectContaining({
            userId: 'owner-1',
            linkUrl: '/t/acme/vendors/v-1',
            title: 'Vendor breach: Acme Hosting',
        }));
    });

    it('does not make a second finding for a breach that already has one', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true, materializeFindings: true }));
        mockDb.finding.findMany.mockResolvedValue([{ id: 'f-old', sourceRef: 'v-1:2026-05-01T00:00:00.000Z' }]);
        const res = await runVendorMonitor(ctx, {
            vendorId: 'v-1', now: NOW,
            breachSignal: { source: 'stub', breached: true, latestBreachAt: '2026-05-01T00:00:00.000Z', breaches: [{ name: 'Dump' }] },
        });
        expect(mockCreateFinding).not.toHaveBeenCalled();
        expect(res.findingsCreated).toBe(0);
        expect(writtenEvents()[0].createdFindingId).toBe('f-old');
    });

    it('leaves a review date already due where it is', async () => {
        const due = new Date('2026-01-01T00:00:00.000Z');
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example', nextReviewAt: due }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true }));
        const res = await runVendorMonitor(ctx, {
            vendorId: 'v-1', now: NOW,
            breachSignal: { source: 'stub', breached: true, latestBreachAt: '2026-05-01T00:00:00.000Z', breaches: [] },
        });
        expect(res.reassessmentTriggered).toBe(true);
        expect(mockDb.vendor.update).not.toHaveBeenCalled();
    });

    it('tells nobody when the vendor has no owner, or when every event was already recorded', async () => {
        const signal = { source: 'stub', breached: true, latestBreachAt: '2026-05-01T00:00:00.000Z', breaches: [] };
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example', ownerUserId: null }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkBreach: true }));
        expect((await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW, breachSignal: signal })).notified).toBe(0);

        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example' }));
        mockDb.vendorPostureEvent.createMany.mockResolvedValue({ count: 0 });
        expect((await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW, breachSignal: signal })).notified).toBe(0);
        expect(mockDb.notification.createMany).not.toHaveBeenCalled();
    });
});

describe('runVendorMonitor: TLS grade', () => {
    it('asks the configured provider, and records a failing grade beside the one it replaced', async () => {
        mockEnv.VENDOR_MONITOR_TLS_PROVIDER = 'header-grade';
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkTls: true, tlsGrade: 'B' }));
        mockTlsGrade.mockResolvedValue({
            source: 'header-grade', outcome: 'GRADED', grade: 'F', signed: true,
            checkedAt: '2026-06-15T11:00:00.000Z', presentHeaders: [], missingHeaders: ['content-security-policy'],
        });
        const res = await runVendorMonitor(ctx, { vendorId: 'v-1', now: NOW });

        expect(mockGetTlsProvider).toHaveBeenCalledWith('header-grade');
        expect(res.tlsGrade).toBe('F');
        expect(writtenEvents()).toEqual([expect.objectContaining({
            eventType: 'TLS_GRADE',
            severity: 'MEDIUM',
            summary: 'TLS / security-header grade for acme.example: F (was B)',
            fingerprint: 'tls:v-1:F:2026-06-15',
        })]);
        expect(mockRecordTlsFetch).toHaveBeenCalledWith({ provider: 'header-grade', outcome: 'GRADED', reason: 'NONE', signed: true });
        expect(mockDb.vendorMonitor.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
            tlsGrade: 'F', tlsCheckedAt: new Date('2026-06-15T11:00:00.000Z'), tlsFetchOutcome: 'GRADED',
        }));
        // A TLS grade is information: nobody is told.
        expect(mockDb.notification.createMany).not.toHaveBeenCalled();
    });

    it('keeps the last grade when the site refused the monitor, and records why', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkTls: true, tlsGrade: 'A' }));
        const res = await runVendorMonitor(ctx, {
            vendorId: 'v-1', now: NOW,
            tlsSignal: {
                source: 'header-grade', outcome: 'REFUSED', refusalReason: 'ROBOTS', grade: null,
                checkedAt: '2026-06-15T11:00:00.000Z', presentHeaders: [], missingHeaders: [],
            },
        });
        expect(res.tlsGrade).toBe('A');
        expect(writtenEvents()).toEqual([]);
        expect(mockRecordTlsFetch).toHaveBeenCalledWith({ provider: 'header-grade', outcome: 'REFUSED', reason: 'ROBOTS', signed: false });
        const update = mockDb.vendorMonitor.update.mock.calls[0][0].data;
        expect(update.tlsCheckedAt).toBeUndefined();
        expect(update.tlsFetchOutcome).toBe('REFUSED');
        expect(update.tlsRefusalReason).toBe('ROBOTS');
        expect(mockLogEvent.mock.calls[0][2].metadata).toEqual(expect.objectContaining({
            tlsFetchOutcome: 'REFUSED', tlsRefusalReason: 'ROBOTS',
        }));
    });

    it('records a first passing grade as information, with nothing it replaced', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(vendor({ domain: 'acme.example' }));
        mockDb.vendorMonitor.findUnique.mockResolvedValue(monitor({ checkTls: true }));
        await runVendorMonitor(ctx, {
            vendorId: 'v-1', now: NOW,
            tlsSignal: {
                source: 'stub', outcome: 'GRADED', grade: 'A',
                checkedAt: '2026-06-15T11:00:00.000Z', presentHeaders: ['strict-transport-security'], missingHeaders: [],
            },
        });
        expect(writtenEvents()).toEqual([expect.objectContaining({
            severity: 'INFO',
            summary: 'TLS / security-header grade for acme.example: A',
        })]);
    });
});

describe('getVendorPosture', () => {
    it('refuses a vendor the workspace does not hold', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(null);
        await expect(getVendorPosture(ctx, 'v-missing')).rejects.toBeInstanceOf(NotFoundError);
    });

    it('names the real providers when they are configured, and calls no grade stale without a monitor', async () => {
        mockEnv.VENDOR_MONITOR_BREACH_PROVIDER = 'hibp-domain';
        mockEnv.VENDOR_MONITOR_TLS_PROVIDER = 'header-grade';
        mockDb.vendor.findFirst.mockResolvedValue({ id: 'v-1', name: 'Acme Hosting', nextReviewAt: null });
        mockDb.vendorMonitor.findUnique.mockResolvedValue(null);
        const res = await getVendorPosture(ctx, 'v-1');
        expect(res.providers).toEqual({ breach: 'hibp-domain', tls: 'header-grade' });
        expect(res.tlsGradeStale).toBe(false);
        expect(res.reportCoverage.grade).toBe('NOT_APPLICABLE');
    });

    it('calls the providers stubs otherwise', async () => {
        mockDb.vendor.findFirst.mockResolvedValue({ id: 'v-1', name: 'Acme Hosting', nextReviewAt: null });
        mockDb.vendorMonitor.findUnique.mockResolvedValue({ tlsGrade: 'B', tlsFetchOutcome: 'GRADED' });
        const res = await getVendorPosture(ctx, 'v-1');
        expect(res.providers).toEqual({ breach: 'stub', tls: 'stub' });
        expect(res.tlsGradeStale).toBe(false);
    });
});

describe('updateVendorMonitor', () => {
    it('refuses a vendor the workspace does not hold, and writes nothing', async () => {
        mockDb.vendor.findFirst.mockResolvedValue(null);
        await expect(updateVendorMonitor(ctx, 'v-missing', { enabled: false })).rejects.toBeInstanceOf(NotFoundError);
        expect(mockDb.vendorMonitor.upsert).not.toHaveBeenCalled();
    });

    it('writes only the switches it was given', async () => {
        mockDb.vendor.findFirst.mockResolvedValue({ id: 'v-1' });
        mockDb.vendorMonitor.upsert.mockResolvedValue({ id: 'm-1' });
        await updateVendorMonitor(ctx, 'v-1', { checkTls: false });
        expect(mockDb.vendorMonitor.upsert).toHaveBeenCalledWith({
            where: { tenantId_vendorId: { tenantId: ctx.tenantId, vendorId: 'v-1' } },
            create: { tenantId: ctx.tenantId, vendorId: 'v-1', checkTls: false },
            update: { checkTls: false },
        });
    });
});

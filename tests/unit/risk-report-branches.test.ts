/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Coverage wave — branch coverage for usecases/risk-report.
 *
 * The existing unit suites (report-renderer, report-sharepoint-delivery,
 * jobs/report-delivery-jobs) cover the renderer + the SharePoint delivery
 * no-op guards. This file targets the UNCOVERED decision branches in the
 * usecase itself:
 *   - assembleReportData aggregation/grouping (ALE present vs null, P90 map
 *     parse, RTO/RPO/revenue accumulation, top-risk sort/slice, empty-data
 *     defaults, sim present vs null, appetite NONE vs set, tenant null
 *     fallbacks)
 *   - listTemplates lazy-seed (all present vs some missing)
 *   - createTemplate optional-field defaults
 *   - generateReport per-format render + COMPLETED vs FAILED paths +
 *     template-not-found
 *   - getReport / listReports found/limit clamps
 *   - deliverReportByEmail no-op guards + happy path + format-meta fallback
 *   - computeNextRun cadence branches
 *   - createSchedule recipient/SharePoint validation
 *   - updateSchedule conditional-spread branches
 *
 * Pure unit test: db-context, prisma, storage, mailer, renderer, and the
 * sibling usecases are mocked at the boundary. No DB.
 */

const mockDbHolder: { db: any } = { db: null };

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDbHolder.db)),
}));

jest.mock('@/app-layer/policies/common', () => ({
    assertCanRead: jest.fn(),
    assertCanWrite: jest.fn(),
}));

// Sibling usecases — controlled per-test so we can drive each branch.
const getLatestSimulation = jest.fn();
const getAppetiteStatus = jest.fn();
jest.mock('@/app-layer/usecases/monte-carlo', () => ({ getLatestSimulation: (...a: any[]) => getLatestSimulation(...a) }));
jest.mock('@/app-layer/usecases/risk-appetite', () => ({ getAppetiteStatus: (...a: any[]) => getAppetiteStatus(...a) }));

// resolveALE: keep the real-ish contract — fairAle wins, else null.
jest.mock('@/app-layer/usecases/fair-calculator', () => ({
    resolveALE: (r: { fairAle: number | null; sleAmount: number | null; aroAmount: number | null }) =>
        r.fairAle != null ? r.fairAle : r.sleAmount != null && r.aroAmount != null ? r.sleAmount * r.aroAmount : null,
}));

const renderCsv = jest.fn((..._a: any[]) => Buffer.from('csv'));
const renderPdf = jest.fn(async (..._a: any[]) => Buffer.from('pdf-bytes'));
const renderPptx = jest.fn(async (..._a: any[]) => Buffer.from('pptx-bytes'));
jest.mock('@/app-layer/reports/risk-report-render', () => ({
    renderCsv: (...a: any[]) => renderCsv(...a),
    renderPdf: (...a: any[]) => renderPdf(...a),
    renderPptx: (...a: any[]) => renderPptx(...a),
}));

const storageWrite = jest.fn(async (..._a: any[]) => undefined);
const openArtefact = jest.fn(() => (async function* () { yield Buffer.from('ARTEFACT'); })());
const findObjectByKey = jest.fn(async (..._a: any[]): Promise<any> => ({ sizeBytes: 8, open: openArtefact }));
jest.mock('@/lib/storage', () => ({
    getStorageProvider: () => ({
        write: (...a: any[]) => storageWrite(...a),
    }),
    findObjectByKey: (...a: any[]) => findObjectByKey(...a),
    generatePathKey: (t: string, n: string) => `tenants/${t}/reports/2026/07/aaaaaaaa-${n}`,
}));

const sendEmail = jest.fn(async (..._a: any[]) => undefined);
jest.mock('@/lib/mailer', () => ({ sendEmail: (...a: any[]) => sendEmail(...a) }));

jest.mock('@/app-layer/integrations/providers/sharepoint', () => ({
    listSharePointConnections: jest.fn().mockResolvedValue([]),
    getSharePointClient: jest.fn(),
}));

import {
    assembleReportData,
    listTemplates,
    createTemplate,
    generateReport,
    getReport,
    listReports,
    deliverReportByEmail,
    openReportArtefact,
    computeNextRun,
    createSchedule,
    updateSchedule,
    deleteSchedule,
    listSchedules,
    FORMAT_META,
} from '@/app-layer/usecases/risk-report';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { makeRequestContext } from '../helpers/make-context';
import { hashForLookup } from '@/lib/security/encryption';

const ctx = makeRequestContext('ADMIN');

function freshDb() {
    return {
        risk: { findMany: jest.fn().mockResolvedValue([]) },
        tenant: { findUnique: jest.fn().mockResolvedValue({ name: 'Acme', currencySymbol: '$' }) },
        reportTemplate: {
            findMany: jest.fn().mockResolvedValue([]),
            createMany: jest.fn().mockResolvedValue({ count: 3 }),
            create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'tpl-1', ...data })),
            findFirst: jest.fn(),
        },
        reportRun: {
            create: jest.fn().mockResolvedValue({ id: 'run-1' }),
            update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'run-1', ...data })),
            findFirst: jest.fn(),
            findMany: jest.fn().mockResolvedValue([{ id: 'run-1' }]),
        },
        // resolveScheduleRecipients resolves each recipient against ACTIVE
        // membership, then the tenant's external allowlist.
        tenantMembership: {
            // Matched on the lookup hash (#5185).
            findMany: jest.fn().mockResolvedValue([
                { user: { emailHash: hashForLookup('a@b.com') } },
                { user: { emailHash: hashForLookup('c@d.com') } },
            ]),
        },
        tenantSecuritySettings: {
            findUnique: jest.fn().mockResolvedValue({ reportRecipientAllowlistJson: null }),
        },
        // deliverReportByEmail reads the workspace's email switch and envelope
        // (#4469). No row = defaults: email on, deployment sender, no BCC.
        tenantNotificationSettings: {
            findUnique: jest.fn().mockResolvedValue(null),
        },
        reportSchedule: {
            create: jest.fn().mockResolvedValue({ id: 'sch-1' }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            findMany: jest.fn().mockResolvedValue([]),
            findFirst: jest.fn().mockResolvedValue({ sharePointDriveId: null }),
        },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDbHolder.db = freshDb();
    // createSchedule now mirrors generateReport's in-tenant template check, so
    // the happy path needs a template to exist.
    mockDbHolder.db.reportTemplate.findFirst.mockResolvedValue({ id: 'tpl-1' });
    // Default sibling-usecase returns; individual tests override.
    getLatestSimulation.mockResolvedValue(null);
    getAppetiteStatus.mockResolvedValue({ status: 'NONE', portfolioAle: 0 });
});

// ── assembleReportData: empty-data defaults ──────────────────────────────
describe('assembleReportData — empty data', () => {
    it('returns null avg/max + no var/appetite when there are no risks', async () => {
        const data = await assembleReportData(ctx, 'My Report');
        expect(data.title).toBe('My Report');
        expect(data.tenantName).toBe('Acme');
        expect(data.currencySymbol).toBe('$');
        expect(data.totals.totalRiskCount).toBe(0);
        expect(data.totals.quantifiedCount).toBe(0);
        expect(data.totals.totalAle).toBe(0);
        expect(data.totals.avgAle).toBeNull(); // quantifiedCount === 0 branch
        expect(data.totals.maxAle).toBeNull(); // quantifiedCount === 0 branch
        expect(data.var).toBeNull(); // latestSim null branch
        expect(data.appetite).toBeNull(); // appetite NONE branch
        expect(data.topRisks).toEqual([]);
        expect(data.bia).toEqual({ withRto: 0, withRpo: 0, totalRevenueAtRisk: 0 });
    });

    it('falls back to tenantId + € when tenant row is null', async () => {
        mockDbHolder.db.tenant.findUnique.mockResolvedValue(null);
        const data = await assembleReportData(ctx, 'T');
        expect(data.tenantName).toBe(ctx.tenantId); // tenant?.name ?? tenantId
        expect(data.currencySymbol).toBe('€'); // ?? '€'
    });
});

// ── assembleReportData: aggregation + grouping + sim + appetite present ───
describe('assembleReportData — populated aggregation', () => {
    it('aggregates ALE, RTO/RPO/revenue, P90 tail map, sim VaR, appetite, top-risk sort/slice', async () => {
        // 12 risks: enough to exercise the slice(0,10), the maxAle update, the
        // null-ALE skip, and the rto/rpo/revenue accumulation independently.
        const risks: any[] = [];
        for (let i = 0; i < 12; i++) {
            risks.push({
                id: `r${i}`,
                title: `Risk ${i}`,
                category: i % 2 === 0 ? 'CYBER' : null,
                fairAle: i === 5 ? null : (i + 1) * 100, // r5 has no fairAle...
                sleAmount: i === 5 ? null : null, // ...and no legacy -> null ALE (skipped)
                aroAmount: null,
                rtoHours: i < 3 ? 4 : null, // 3 with RTO
                rpoHours: i < 2 ? 2 : null, // 2 with RPO
                revenueAtRisk: i < 4 ? 1000 : null, // 4 with revenue
            });
        }
        mockDbHolder.db.risk.findMany.mockResolvedValue(risks);

        getLatestSimulation.mockResolvedValue({
            portfolioMean: 50,
            portfolioP95: 95,
            portfolioP99: 99,
            // B2-6 — these rows now go through `parsePerRiskResults`, the
            // single validated read of this Json column, so `aleMean` is
            // required. The previous fixture omitted it, encoding a row the
            // WRITER cannot produce: `monte-carlo.ts` types `perRisk` with
            // `aleMean: number` and computes it unconditionally from the
            // sample sum. The old report-local reader accepted such a row
            // and the canonical reader did not — which is precisely the
            // divergence B2-6 removed.
            perRiskResultsJson: [
                { riskId: 'r11', aleMean: 90, aleP90: 111 }, // valid -> mapped (r11 = top ALE, survives slice)
                { riskId: 'r1', aleMean: 5, aleP90: 'nope' }, // aleP90 not a number -> falls back to the mean
                { riskId: 42, aleMean: 5, aleP90: 7 }, // riskId not a string -> skipped
                { riskId: 'r3', aleP90: 7 }, // no aleMean -> skipped (nothing to fall back to)
                { nope: true }, // missing fields -> skipped
            ],
        });
        getAppetiteStatus.mockResolvedValue({ status: 'BREACHED', portfolioAle: 1234 });

        const data = await assembleReportData(ctx, 'Big');

        expect(data.totals.totalRiskCount).toBe(12);
        // r5 produces null ALE so it's skipped: 11 quantified.
        expect(data.totals.quantifiedCount).toBe(11);
        expect(data.totals.avgAle).not.toBeNull();
        expect(data.totals.maxAle).toBe(1200); // r11 = 12*100
        expect(data.bia).toEqual({ withRto: 3, withRpo: 2, totalRevenueAtRisk: 4000 });

        // var present branch
        expect(data.var).toEqual({ mean: 50, p95: 95, p99: 99 });
        // appetite non-NONE branch
        expect(data.appetite).toEqual({ status: 'BREACHED', portfolioAle: 1234 });

        // top risks sorted desc + sliced to 10
        expect(data.topRisks).toHaveLength(10);
        expect(data.topRisks[0].ale).toBe(1200);
        // r11's P90 came from the map; everyone else null
        const r11 = data.topRisks.find((t) => t.title === 'Risk 11');
        expect(r11?.aleP90).toBe(111);
        const r2 = data.topRisks.find((t) => t.title === 'Risk 2');
        expect(r2?.aleP90).toBeNull(); // absent from the map -> `?? null`
        // r1 had a non-numeric aleP90: the shared parse degrades it to the
        // mean rather than dropping the risk, so the report shows a number
        // and it is the honest one. The old report-local reader dropped it.
        const r1 = data.topRisks.find((t) => t.title === 'Risk 1');
        expect(r1?.aleP90).toBe(5);
        // r3 had no aleMean at all -> no entry, so `?? null`.
        const r3 = data.topRisks.find((t) => t.title === 'Risk 3');
        expect(r3?.aleP90).toBeNull();
    });

    it('ignores perRiskResultsJson when it is not an array', async () => {
        mockDbHolder.db.risk.findMany.mockResolvedValue([
            { id: 'r0', title: 'R0', category: 'X', fairAle: 10, sleAmount: null, aroAmount: null, rtoHours: null, rpoHours: null, revenueAtRisk: null },
        ]);
        getLatestSimulation.mockResolvedValue({ portfolioMean: 1, portfolioP95: 2, portfolioP99: 3, perRiskResultsJson: 'not-an-array' });
        const data = await assembleReportData(ctx, 'T');
        expect(data.topRisks[0].aleP90).toBeNull();
        expect(data.var).not.toBeNull();
    });

    it('uses legacy SLE×ARO when fairAle is absent', async () => {
        mockDbHolder.db.risk.findMany.mockResolvedValue([
            { id: 'r0', title: 'R0', category: null, fairAle: null, sleAmount: 5, aroAmount: 3, rtoHours: null, rpoHours: null, revenueAtRisk: null },
        ]);
        const data = await assembleReportData(ctx, 'T');
        expect(data.totals.quantifiedCount).toBe(1);
        expect(data.totals.totalAle).toBe(15); // 5 * 3 via mocked resolveALE
    });
});

// ── listTemplates: lazy-seed branches ────────────────────────────────────
describe('listTemplates', () => {
    it('seeds all 3 system templates when none exist, then returns the refetch', async () => {
        const seeded = [{ id: 't1', type: 'PORTFOLIO_SUMMARY', isSystem: true }];
        mockDbHolder.db.reportTemplate.findMany
            .mockResolvedValueOnce([]) // initial: nothing
            .mockResolvedValueOnce(seeded); // post-seed refetch
        const out = await listTemplates(ctx);
        expect(mockDbHolder.db.reportTemplate.createMany).toHaveBeenCalledTimes(1);
        const createdRows = mockDbHolder.db.reportTemplate.createMany.mock.calls[0][0].data;
        expect(createdRows).toHaveLength(3); // all missing
        expect(out).toBe(seeded);
    });

    it('returns existing without seeding when all system templates are present', async () => {
        const existing = [
            { id: 'a', type: 'PORTFOLIO_SUMMARY', isSystem: true },
            { id: 'b', type: 'RISK_DEEP_DIVE', isSystem: true },
            { id: 'c', type: 'BIA', isSystem: true },
            { id: 'd', type: 'CUSTOM', isSystem: false }, // non-system, filtered out of haveSystem
        ];
        mockDbHolder.db.reportTemplate.findMany.mockResolvedValueOnce(existing);
        const out = await listTemplates(ctx);
        expect(mockDbHolder.db.reportTemplate.createMany).not.toHaveBeenCalled(); // missing.length === 0
        expect(out).toBe(existing);
    });

    it('seeds only the missing subset', async () => {
        mockDbHolder.db.reportTemplate.findMany
            .mockResolvedValueOnce([{ id: 'a', type: 'BIA', isSystem: true }]) // only BIA present
            .mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
        await listTemplates(ctx);
        const createdRows = mockDbHolder.db.reportTemplate.createMany.mock.calls[0][0].data;
        expect(createdRows.map((r: any) => r.type).sort()).toEqual(['PORTFOLIO_SUMMARY', 'RISK_DEEP_DIVE']);
    });
});

// ── createTemplate: optional-field defaulting ────────────────────────────
describe('createTemplate', () => {
    it('defaults description to null and configJson to {} when omitted', async () => {
        await createTemplate(ctx, { name: 'X', type: 'BIA' });
        const data = mockDbHolder.db.reportTemplate.create.mock.calls[0][0].data;
        expect(data.description).toBeNull();
        expect(data.configJson).toEqual({});
        expect(data.isSystem).toBe(false);
    });

    it('passes through provided description + configJson', async () => {
        await createTemplate(ctx, { name: 'X', type: 'BIA', description: 'd', configJson: { a: 1 } });
        const data = mockDbHolder.db.reportTemplate.create.mock.calls[0][0].data;
        expect(data.description).toBe('d');
        expect(data.configJson).toEqual({ a: 1 });
    });
});

// ── generateReport: format dispatch + success/failure ────────────────────
describe('generateReport', () => {
    beforeEach(() => {
        mockDbHolder.db.reportTemplate.findFirst.mockResolvedValue({ id: 'tpl-1', name: 'Portfolio' });
    });

    it('throws notFound when the template is missing', async () => {
        mockDbHolder.db.reportTemplate.findFirst.mockResolvedValue(null);
        await expect(generateReport(ctx, 'missing', {}, 'PDF')).rejects.toThrow(/not found/i);
        expect(mockDbHolder.db.reportRun.create).not.toHaveBeenCalled();
    });

    it('renders CSV and marks the run COMPLETED', async () => {
        const out = await generateReport(ctx, 'tpl-1', {}, 'CSV');
        expect(renderCsv).toHaveBeenCalledTimes(1);
        expect(renderPdf).not.toHaveBeenCalled();
        expect(storageWrite).toHaveBeenCalledTimes(1);
        expect(out.status).toBe('COMPLETED');
        expect(out.outputPath).toContain('report-run-1.csv');
    });

    it('renders PPTX via the async renderer', async () => {
        await generateReport(ctx, 'tpl-1', {}, 'PPTX');
        expect(renderPptx).toHaveBeenCalledTimes(1);
        expect(renderCsv).not.toHaveBeenCalled();
    });

    it('renders PDF by default (neither CSV nor PPTX)', async () => {
        await generateReport(ctx, 'tpl-1', {}, 'PDF');
        expect(renderPdf).toHaveBeenCalledTimes(1);
    });

    it('marks the run FAILED with an Error message when render throws an Error', async () => {
        renderPdf.mockRejectedValueOnce(new Error('boom'));
        await expect(generateReport(ctx, 'tpl-1', {}, 'PDF')).rejects.toThrow('boom');
        const updates = mockDbHolder.db.reportRun.update.mock.calls;
        const failData = updates[updates.length - 1][0].data;
        expect(failData.status).toBe('FAILED');
        expect(failData.errorMessage).toBe('boom'); // err instanceof Error branch
    });

    it('stringifies a non-Error throw into errorMessage', async () => {
        renderPdf.mockImplementationOnce(() => { throw 'stringy'; });
        await expect(generateReport(ctx, 'tpl-1', {}, 'PDF')).rejects.toBe('stringy');
        const updates = mockDbHolder.db.reportRun.update.mock.calls;
        const failData = updates[updates.length - 1][0].data;
        expect(failData.errorMessage).toBe('stringy'); // String(err) branch
    });
});

// ── getReport ────────────────────────────────────────────────────────────
describe('getReport', () => {
    it('returns the run when found', async () => {
        mockDbHolder.db.reportRun.findFirst.mockResolvedValue({ id: 'run-1' });
        expect(await getReport(ctx, 'run-1')).toEqual({ id: 'run-1' });
    });
    it('throws notFound when absent', async () => {
        mockDbHolder.db.reportRun.findFirst.mockResolvedValue(null);
        await expect(getReport(ctx, 'x')).rejects.toThrow(/not found/i);
    });
});

// ── listReports: limit clamps ────────────────────────────────────────────
describe('listReports', () => {
    it('defaults the limit to 50 when none given', async () => {
        await listReports(ctx);
        expect(mockDbHolder.db.reportRun.findMany.mock.calls[0][0].take).toBe(50);
    });
    it('uses a smaller provided limit', async () => {
        await listReports(ctx, { limit: 10 });
        expect(mockDbHolder.db.reportRun.findMany.mock.calls[0][0].take).toBe(10);
    });
    it('clamps a too-large limit to 200', async () => {
        await listReports(ctx, { limit: 9999 });
        expect(mockDbHolder.db.reportRun.findMany.mock.calls[0][0].take).toBe(200);
    });
});

// ── deliverReportByEmail: no-op guards + happy + format fallback ──────────
describe('deliverReportByEmail', () => {
    // `openReportArtefact` now asserts the storage key belongs to the ctx
    // tenant, so the stub key must be a real tenant-scoped key rather than the
    // previous arbitrary 'tenant/report.pdf'.
    const completed = {
        id: 'r1',
        outputPath: `tenants/${ctx.tenantId}/reports/2026/07/aaaaaaaa-report_r1.pdf`,
        format: 'PDF',
        status: 'COMPLETED',
    };

    it('no-ops (0) when the run is not COMPLETED', async () => {
        expect(await deliverReportByEmail(ctx, { ...completed, status: 'FAILED' }, ['a@b.com'], 'L')).toBe(0);
        expect(sendEmail).not.toHaveBeenCalled();
    });
    it('no-ops (0) when there is no outputPath', async () => {
        expect(await deliverReportByEmail(ctx, { ...completed, outputPath: null }, ['a@b.com'], 'L')).toBe(0);
        expect(sendEmail).not.toHaveBeenCalled();
    });
    it('no-ops (0) when there are no recipients', async () => {
        expect(await deliverReportByEmail(ctx, completed, [], 'L')).toBe(0);
        expect(sendEmail).not.toHaveBeenCalled();
    });
    it('sends with PDF meta + returns recipient count', async () => {
        const n = await deliverReportByEmail(ctx, completed, ['a@b.com', 'c@d.com'], 'Q2 Report');
        expect(n).toBe(2);
        const arg = sendEmail.mock.calls[0][0];
        expect(arg.to).toBe('a@b.com, c@d.com');
        expect(arg.attachments[0].contentType).toBe('application/pdf');
        expect(arg.attachments[0].filename).toBe('risk-report-r1.pdf');
    });
    it('finds the report by its key, as this workspace’s', async () => {
        await deliverReportByEmail(ctx, completed, ['a@b.com'], 'L');
        expect(findObjectByKey).toHaveBeenCalledWith(completed.outputPath, { tenantId: ctx.tenantId });
        expect(sendEmail.mock.calls[0][0].attachments[0].content.toString()).toBe('ARTEFACT');
    });
    it('refuses to send one too large for memory, before reading it', async () => {
        findObjectByKey.mockResolvedValueOnce({ sizeBytes: MAX_IN_MEMORY_BYTES + 1, open: openArtefact });
        await expect(deliverReportByEmail(ctx, completed, ['a@b.com'], 'L')).rejects.toMatchObject({
            details: { reason: 'REPORT_TOO_LARGE_TO_SEND' },
        });
        expect(openArtefact).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
    });
    it('says the report is gone when no store holds it', async () => {
        findObjectByKey.mockResolvedValueOnce(null);
        await expect(openReportArtefact(ctx, completed.outputPath)).rejects.toMatchObject({ status: 404 });
    });
    it('falls back to PDF meta when the run format is unknown', async () => {
        const n = await deliverReportByEmail(ctx, { ...completed, format: 'WEIRD' }, ['a@b.com'], 'L');
        expect(n).toBe(1);
        const arg = sendEmail.mock.calls[0][0];
        expect(arg.attachments[0].contentType).toBe(FORMAT_META.PDF.mime); // ?? FORMAT_META.PDF branch
    });
    it('uses CSV meta for a CSV run', async () => {
        await deliverReportByEmail(ctx, { ...completed, format: 'CSV' }, ['a@b.com'], 'L');
        expect(sendEmail.mock.calls[0][0].attachments[0].contentType).toBe('text/csv');
    });

    // Owner decision of 2026-10-29 (#4469): scheduled reports follow the
    // workspace's email settings, as outbox email does.
    it('sends nothing, and reads no artefact, when the workspace has switched email off', async () => {
        mockDbHolder.db.tenantNotificationSettings.findUnique.mockResolvedValue({
            enabled: false,
            defaultFromName: 'Acme GRC',
            defaultFromEmail: 'grc@acme.test',
            complianceMailbox: 'archive@acme.test',
            mutedInAppTypes: [],
        });

        expect(await deliverReportByEmail(ctx, completed, ['a@b.com'], 'L')).toBe(0);
        expect(sendEmail).not.toHaveBeenCalled();
        expect(findObjectByKey).not.toHaveBeenCalled();
        // The switch is THIS tenant's.
        expect(mockDbHolder.db.tenantNotificationSettings.findUnique.mock.calls[0][0].where)
            .toEqual({ tenantId: ctx.tenantId });
    });

    it('sends from the workspace sender with its compliance BCC when email is on', async () => {
        mockDbHolder.db.tenantNotificationSettings.findUnique.mockResolvedValue({
            enabled: true,
            defaultFromName: 'Acme GRC',
            defaultFromEmail: 'grc@acme.test',
            complianceMailbox: 'archive@acme.test',
            mutedInAppTypes: [],
        });

        expect(await deliverReportByEmail(ctx, completed, ['a@b.com'], 'L')).toBe(1);
        expect(sendEmail.mock.calls[0][0]).toMatchObject({
            from: 'Acme GRC <grc@acme.test>',
            bcc: 'archive@acme.test',
        });
    });
});

// ── computeNextRun: cadence branches ─────────────────────────────────────
describe('computeNextRun', () => {
    const from = new Date('2026-01-15T00:00:00.000Z');
    it('adds 7 days for WEEKLY', () => {
        expect(computeNextRun('WEEKLY', from).toISOString()).toBe('2026-01-22T00:00:00.000Z');
    });
    it('adds 3 months for QUARTERLY', () => {
        expect(computeNextRun('QUARTERLY', from).toISOString()).toBe('2026-04-15T00:00:00.000Z');
    });
    it('adds 1 month for MONTHLY (default branch)', () => {
        expect(computeNextRun('MONTHLY', from).toISOString()).toBe('2026-02-15T00:00:00.000Z');
    });
    it('adds 1 month for any unrecognised cadence (else default)', () => {
        expect(computeNextRun('NONSENSE', from).toISOString()).toBe('2026-02-15T00:00:00.000Z');
    });

    /**
     * ═══ MONTH END, WHICH NOTHING COVERED (#3802) ═══
     *
     * The four cases above all start on the 15th, so none of them could see the
     * bug: this used a bare `setUTCMonth`, and a bare `setUTCMonth` OVERFLOWS
     * instead of clamping. 31 January + 1 month returned 3 MARCH.
     *
     * The consequence was not a one-off off-by-two. `report-delivery-jobs.ts`
     * recomputes from the run instant, so after one roll a month-end schedule
     * permanently became a 3rd-of-month schedule — and February, having no
     * 31st and now no 3rd-of-month row either, got no report at all while the
     * UI went on stating the schedule the user had declared.
     */
    describe('clamps to month end rather than overflowing into the next month', () => {
        it('31 January + MONTHLY is 28 February, not 3 March', () => {
            expect(computeNextRun('MONTHLY', new Date('2026-01-31T00:00:00.000Z')).toISOString()).toBe(
                '2026-02-28T00:00:00.000Z',
            );
        });

        it('and 29 February in a leap year', () => {
            expect(computeNextRun('MONTHLY', new Date('2028-01-31T00:00:00.000Z')).toISOString()).toBe(
                '2028-02-29T00:00:00.000Z',
            );
        });

        it('31 January + QUARTERLY is 30 April, not 1 May', () => {
            expect(computeNextRun('QUARTERLY', new Date('2026-01-31T00:00:00.000Z')).toISOString()).toBe(
                '2026-04-30T00:00:00.000Z',
            );
        });

        it('31 May + MONTHLY is 30 June, not 1 July', () => {
            expect(computeNextRun('MONTHLY', new Date('2026-05-31T00:00:00.000Z')).toISOString()).toBe(
                '2026-06-30T00:00:00.000Z',
            );
        });

        it('keeps the day when the target month HAS it — the control', () => {
            // Without this, every assertion above is satisfied by a function
            // that always returns the last day of the month.
            expect(computeNextRun('MONTHLY', new Date('2026-03-30T00:00:00.000Z')).toISOString()).toBe(
                '2026-04-30T00:00:00.000Z',
            );
            expect(computeNextRun('MONTHLY', new Date('2026-03-15T00:00:00.000Z')).toISOString()).toBe(
                '2026-04-15T00:00:00.000Z',
            );
        });

        it('stays an exact UTC instant, so a DST boundary cannot move the day', () => {
            // The reason `risk-report` uses the UTC-clamped sibling rather than
            // `computeNextDueAt`: a schedule row is an instant the delivery job
            // claims with `nextRunAt <= now`. Through the wall-clock path this
            // returned 2026-04-14T23:00:00Z — a schedule set for the 15th
            // becoming claimable on the 14th.
            const r = computeNextRun('QUARTERLY', new Date('2026-01-15T00:00:00.000Z'));
            expect(r.toISOString()).toBe('2026-04-15T00:00:00.000Z');
            expect(r.getUTCHours()).toBe(0);
        });
    });
});

// ── createSchedule: validation + defaulting ──────────────────────────────
describe('createSchedule', () => {
    it('throws badRequest when there is no recipient and no SharePoint destination', async () => {
        await expect(createSchedule(ctx, { templateId: 't', cadence: 'MONTHLY', recipients: [] }))
            .rejects.toThrow(/at least one recipient/i);
        expect(mockDbHolder.db.reportSchedule.create).not.toHaveBeenCalled();
    });

    it('creates when recipients are present (defaults format/parameters/deliveryDay/SP)', async () => {
        await createSchedule(ctx, { templateId: 't', cadence: 'WEEKLY', recipients: ['a@b.com'] });
        const data = mockDbHolder.db.reportSchedule.create.mock.calls[0][0].data;
        expect(data.format).toBe('PDF'); // ?? 'PDF'
        expect(data.parametersJson).toEqual({}); // ?? {}
        expect(data.deliveryDay).toBeNull(); // ?? null
        expect(data.sharePointDriveId).toBeNull();
        expect(data.sharePointFolderId).toBeNull();
        expect(data.isActive).toBe(true);
    });

    it('creates when only a SharePoint destination is present (no recipients)', async () => {
        await createSchedule(ctx, { templateId: 't', cadence: 'MONTHLY', recipients: [], sharePointDriveId: 'drive-1' });
        expect(mockDbHolder.db.reportSchedule.create).toHaveBeenCalledTimes(1);
    });

    it('passes through provided format/parameters/deliveryDay/SP folder', async () => {
        await createSchedule(ctx, {
            templateId: 't', cadence: 'QUARTERLY', recipients: ['a@b.com'],
            format: 'CSV', parameters: { confidenceLevel: 0.95 }, deliveryDay: 3,
            sharePointDriveId: 'd', sharePointFolderId: 'f',
        });
        const data = mockDbHolder.db.reportSchedule.create.mock.calls[0][0].data;
        expect(data.format).toBe('CSV');
        expect(data.parametersJson).toEqual({ confidenceLevel: 0.95 });
        expect(data.deliveryDay).toBe(3);
        expect(data.sharePointDriveId).toBe('d');
        expect(data.sharePointFolderId).toBe('f');
    });
});

// ── updateSchedule: conditional-spread branches ──────────────────────────
describe('updateSchedule', () => {
    it('updates nothing extra when patch is empty', async () => {
        await updateSchedule(ctx, 's1', {});
        expect(mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data).toEqual({});
    });
    it('includes isActive even when false (undefined-check branch)', async () => {
        await updateSchedule(ctx, 's1', { isActive: false });
        expect(mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data).toEqual({ isActive: false });
    });
    it('includes cadence + recipients when provided', async () => {
        // Recipients must resolve on the EDIT path too — gating only create
        // would let a writer save an innocuous schedule and re-point it after.
        await updateSchedule(ctx, 's1', { cadence: 'WEEKLY', recipients: ['a@b.com'] });
        const data = mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data;
        expect(data.cadence).toBe('WEEKLY');
        expect(data.recipientsJson).toEqual(['a@b.com']);
        expect('isActive' in data).toBe(false);
    });

    it('recomputes nextRunAt when the cadence changes', async () => {
        // Without this, switching MONTHLY -> WEEKLY left the stored nextRunAt a
        // month out and the row went on rendering that date — the UI stating a
        // schedule the system was not keeping.
        await updateSchedule(ctx, 's1', { cadence: 'WEEKLY' });
        const data = mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data;
        expect(data.cadence).toBe('WEEKLY');
        expect(data.nextRunAt).toBeInstanceOf(Date);
        // A week out, not a month.
        const days = (data.nextRunAt.getTime() - Date.now()) / 86_400_000;
        expect(days).toBeGreaterThan(6.5);
        expect(days).toBeLessThan(7.5);
    });

    it('leaves nextRunAt alone when the cadence is NOT part of the patch', async () => {
        // Pausing or re-addressing a schedule must not silently reschedule it.
        await updateSchedule(ctx, 's1', { isActive: false });
        const data = mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data;
        expect('nextRunAt' in data).toBe(false);
    });

    it('persists format and the deep-dive scope from the edit path', async () => {
        // Both were stored at creation and neither was editable, so a deep-dive
        // schedule's scope was write-once and invisible.
        await updateSchedule(ctx, 's1', { format: 'CSV', parameters: { riskId: 'risk-9' } });
        const data = mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data;
        expect(data.format).toBe('CSV');
        expect(data.parametersJson).toEqual({ riskId: 'risk-9' });
    });

    it('refuses to empty the recipients of a schedule that only sends email (#4774)', async () => {
        await expect(updateSchedule(ctx, 's1', { recipients: [] })).rejects.toThrow(/at least one recipient or a SharePoint destination/);
        expect(mockDbHolder.db.reportSchedule.updateMany).not.toHaveBeenCalled();
    });

    it('lets a SharePoint schedule go without email recipients (#4774)', async () => {
        mockDbHolder.db.reportSchedule.findFirst.mockResolvedValue({ sharePointDriveId: 'drive-1' });
        await updateSchedule(ctx, 's1', { recipients: [] });
        expect(mockDbHolder.db.reportSchedule.updateMany.mock.calls[0][0].data.recipientsJson).toEqual([]);
    });

    it('rejects a non-member recipient on the edit path', async () => {
        await expect(
            updateSchedule(ctx, 's1', { recipients: ['attacker@example.com'] }),
        ).rejects.toThrow(/not a member of this tenant/);
        expect(mockDbHolder.db.reportSchedule.updateMany).not.toHaveBeenCalled();
    });
});

// ── Recipient validation — the exfiltration channel itself ───────────────
describe('scheduled delivery cannot be aimed at an arbitrary address', () => {
    it('refuses a schedule whose recipient is neither a member nor allowlisted', async () => {
        // The headline attack: an EDITOR points the tenant's portfolio-risk PDF
        // at an address they control, weekly, forever.
        await expect(
            createSchedule(ctx, {
                templateId: 'tpl-1',
                cadence: 'WEEKLY',
                recipients: ['attacker@example.com'],
            }),
        ).rejects.toThrow(/not a member of this tenant/);
        expect(mockDbHolder.db.reportSchedule.create).not.toHaveBeenCalled();
    });

    it('accepts an allowlisted external recipient when the caller may schedule externally', async () => {
        mockDbHolder.db.tenantSecuritySettings.findUnique.mockResolvedValue({
            reportRecipientAllowlistJson: ['@kpmg.com'],
        });
        await createSchedule(ctx, {
            templateId: 'tpl-1',
            cadence: 'WEEKLY',
            recipients: ['auditor@kpmg.com'],
        });
        expect(mockDbHolder.db.reportSchedule.create).toHaveBeenCalled();
    });

    it('refuses an allowlisted external recipient WITHOUT reports.schedule_external', async () => {
        // Two independent gates: the allowlist says the address is acceptable,
        // the permission says who may aim a standing feed at it.
        mockDbHolder.db.tenantSecuritySettings.findUnique.mockResolvedValue({
            reportRecipientAllowlistJson: ['@kpmg.com'],
        });
        const editorCtx = {
            ...ctx,
            appPermissions: {
                ...ctx.appPermissions,
                reports: { ...ctx.appPermissions.reports, schedule_external: false },
            },
        };
        await expect(
            createSchedule(editorCtx, {
                templateId: 'tpl-1',
                cadence: 'WEEKLY',
                recipients: ['auditor@kpmg.com'],
            }),
        ).rejects.toThrow(/requires an administrator/);
        expect(mockDbHolder.db.reportSchedule.create).not.toHaveBeenCalled();
    });

    it('caps the recipient count', async () => {
        const many = Array.from({ length: 25 }, (_, i) => `p${i}@acme.test`);
        await expect(
            createSchedule(ctx, { templateId: 'tpl-1', cadence: 'WEEKLY', recipients: many }),
        ).rejects.toThrow(/at most 20 recipients/);
    });

    it('records the schedule author, so the cron need not borrow an identity', async () => {
        await createSchedule(ctx, {
            templateId: 'tpl-1',
            cadence: 'WEEKLY',
            recipients: ['a@b.com'],
        });
        const data = mockDbHolder.db.reportSchedule.create.mock.calls[0][0].data;
        expect(data.createdByUserId).toBe(ctx.userId);
    });

    it('refuses a cross-tenant templateId instead of persisting a broken FK', async () => {
        // generateReport verified the template; createSchedule did not, so a
        // foreign id was stamped with THIS tenant's tenantId.
        mockDbHolder.db.reportTemplate.findFirst.mockResolvedValue(null);
        await expect(
            createSchedule(ctx, {
                templateId: 'tpl-from-another-tenant',
                cadence: 'WEEKLY',
                recipients: ['a@b.com'],
            }),
        ).rejects.toThrow(/Report template not found/);
        expect(mockDbHolder.db.reportSchedule.create).not.toHaveBeenCalled();
    });
});

// ── deleteSchedule / listSchedules ───────────────────────────────────────
describe('deleteSchedule + listSchedules', () => {
    it('deletes by id + tenant', async () => {
        await deleteSchedule(ctx, 's1');
        expect(mockDbHolder.db.reportSchedule.deleteMany).toHaveBeenCalledWith({ where: { id: 's1', tenantId: ctx.tenantId } });
    });
    it('lists schedules', async () => {
        mockDbHolder.db.reportSchedule.findMany.mockResolvedValue([{ id: 's1' }]);
        expect(await listSchedules(ctx)).toEqual([{ id: 's1' }]);
    });
});

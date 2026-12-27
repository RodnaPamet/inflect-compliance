/**
 * Unit tests — compliance-posture usecase wiring.
 *
 * Verifies gatherPostureSignals maps the executive dashboard + per-framework
 * coverage into the aggregate signals, and generateCompliancePostureSummary
 * runs signals → provider → output-guard → upsert (provider mocked).
 */
import { makeRequestContext } from '../helpers/make-context';

// ── Mocks (declared before importing the usecase) ──────────────────────

const mockGetExecutiveDashboard = jest.fn();
const mockListFrameworks = jest.fn();
const mockProviderGenerate = jest.fn();
const mockUpsert = jest.fn().mockResolvedValue({});
const mockLinkFindMany = jest.fn();
const mockReqGroupBy = jest.fn();

const mockSecSettings = jest.fn();
jest.mock('@/app-layer/usecases/dashboard', () => ({
    getExecutiveDashboard: (...a: unknown[]) => mockGetExecutiveDashboard(...a),
}));
jest.mock('@/app-layer/usecases/framework', () => ({
    listFrameworks: (...a: unknown[]) => mockListFrameworks(...a),
}));
// Captures the SELECTION the usecase passes (#5192). The factory decides
// residency; this file's job is to prove the caller hands it the tenant's
// posture at all — the factory's own behaviour is pinned by
// tests/guards/every-ai-surface-honours-tenant-residency.test.ts.
/** The selection shape the usecase passes; only `residency` is asserted here. */
type PostureSelection = { residency?: 'EXTERNAL' | 'LOCAL_ONLY' | null } | undefined;
const mockGetPostureProvider = jest.fn((_selection?: PostureSelection) => ({
    providerName: 'stub',
    generate: mockProviderGenerate,
}));
jest.mock('@/app-layer/ai/compliance-posture/provider', () => ({
    getCompliancePostureProvider: (selection?: PostureSelection) =>
        mockGetPostureProvider(selection),
}));
jest.mock('@/lib/db-context', () => ({
    // Invoke the callback with a fake tenant-scoped client.
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            controlRequirementLink: { findMany: (...a: unknown[]) => mockLinkFindMany(...a) },
            frameworkRequirement: { groupBy: (...a: unknown[]) => mockReqGroupBy(...a) },
            compliancePostureSummary: { upsert: (...a: unknown[]) => mockUpsert(...a) },
            // #5192 — the usecase now reads the tenant's AI-residency posture.
            // A mocked client without this delegate describes a database with
            // no `TenantSecuritySettings` table.
            tenantSecuritySettings: { findUnique: (...a: unknown[]) => mockSecSettings(...a) },
        }),
}));
/** The workspace's product edition, read from its organization. */
const mockEdition = jest.fn(async () => 'COMPLIANCE');
jest.mock('@/lib/edition/tenant-edition', () => ({ readTenantEdition: () => mockEdition() }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import type { CompliancePostureSummary } from '@prisma/client';
import {
    gatherPostureSignals,
    generateCompliancePostureSummary,
    toPostureDto,
} from '@/app-layer/usecases/compliance-posture';

function execFixture() {
    return {
        stats: { openFindings: 2, highRisks: 3 },
        controlCoverage: { applicable: 40, implemented: 30, inProgress: 5, notStarted: 5, coveragePercent: 75 },
        riskBySeverity: { critical: 1, high: 2, medium: 4, low: 3 },
        evidenceExpiry: { overdue: 3, dueSoon7d: 1, dueSoon30d: 2, current: 90 },
        taskSummary: { open: 8, overdue: 1 },
        policySummary: { total: 5, overdueReview: 2 },
        vendorSummary: { overdueReview: 1 },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGetExecutiveDashboard.mockResolvedValue(execFixture());
    mockListFrameworks.mockResolvedValue([
        { id: 'fw-iso', key: 'ISO27001', name: 'ISO/IEC 27001', _count: { requirements: 93 } },
        { id: 'fw-soc', key: 'SOC2', name: 'SOC 2', _count: { requirements: 60 } },
    ]);
    // LIVE requirement counts, the denominator (#5261).
    mockReqGroupBy.mockResolvedValue([
        { frameworkId: 'fw-iso', _count: { _all: 93 } },
        { frameworkId: 'fw-soc', _count: { _all: 60 } },
    ]);
    /**
     * Each link now carries its CONTROL, because the signal reports two different
     * things about a framework and only one of them is a link count:
     * `requirementsMappedPercent` (a link exists) and
     * `requirementsImplementedPercent` (the mapped controls roll up to
     * implemented). A double that returns only `requirementId` can express the
     * first and not the second — which is exactly the state that let a tenant
     * who had installed a pack and done no work read 100% coverage.
     *
     * So the ISO rows are deliberately SPLIT: 20 implemented and 30 not, against
     * 50 mapped. A fixture where every control were implemented would make the
     * two percentages identical and the distinction untestable.
     */
    const link = (reqId: string, frameworkId: string, status: string) => ({
        requirementId: reqId,
        applicability: null, // inherit the control's own — the common case
        requirement: { frameworkId },
        control: { status, applicability: 'APPLICABLE', exceptions: [] },
    });
    mockLinkFindMany.mockResolvedValue([
        // ISO — 50 distinct mapped of 93 (~54%), of which 20 implemented (~22%),
        // plus a duplicate to prove distinct counting.
        ...Array.from({ length: 50 }, (_, i) =>
            link(`iso-${i}`, 'fw-iso', i < 20 ? 'IMPLEMENTED' : 'IN_PROGRESS'),
        ),
        link('iso-0', 'fw-iso', 'IMPLEMENTED'), // duplicate → distinct
        // SOC2 — 1 distinct mapped of 60 (~2%), the clear weakest, not implemented.
        link('soc-1', 'fw-soc', 'NOT_STARTED'),
    ]);
    mockProviderGenerate.mockResolvedValue({
        postureLabel: 'ESTABLISHED',
        maturityScore: 68,
        summaryText: 'Established posture.',
        advice: [{ title: 'Refresh evidence', detail: 'Overdue items.', priority: 'high' }],
        provider: 'stub',
        isFallback: false,
    });
});

describe('gatherPostureSignals', () => {
    it('maps executive dashboard counts into aggregate signals', async () => {
        const ctx = makeRequestContext('ADMIN');
        const signals = await gatherPostureSignals(ctx);

        expect(signals.controls.coveragePercent).toBe(75);
        expect(signals.risks).toEqual({ total: 10, critical: 1, high: 2, medium: 4, low: 3 });
        expect(signals.evidence.overdue).toBe(3);
        expect(signals.evidence.dueSoon).toBe(3); // 1 + 2
        expect(signals.findings.open).toBe(2);
        expect(signals.tasks).toEqual({ open: 8, overdue: 1 });
        expect(signals.policies.overdueReview).toBe(2);
        expect(signals.vendors.overdueReview).toBe(1);
    });

    it('divides by LIVE requirements, not every requirement ever imported (#5261)', async () => {
        // ISO's library dropped 43 requirements: `_count` still says 93, but
        // only 50 are live, and all 50 are mapped. The numerator already
        // skipped deprecated ones, so the old denominator capped it at 54%.
        mockReqGroupBy.mockResolvedValue([
            { frameworkId: 'fw-iso', _count: { _all: 50 } },
            { frameworkId: 'fw-soc', _count: { _all: 60 } },
        ]);
        const signals = await gatherPostureSignals(makeRequestContext('ADMIN'));
        const iso = signals.frameworks.find((f) => f.key === 'ISO27001');
        expect(iso?.total).toBe(50);
        expect(iso?.requirementsMappedPercent).toBe(100);
        expect(mockReqGroupBy).toHaveBeenCalledWith(expect.objectContaining({
            where: { frameworkId: { in: ['fw-iso', 'fw-soc'] }, deprecatedAt: null },
        }));
    });

    it('computes distinct per-framework coverage, weakest first', async () => {
        const ctx = makeRequestContext('ADMIN');
        const signals = await gatherPostureSignals(ctx);

        // ISO: 50 distinct mapped of 93 (~54%); SOC2: 1 of 60 (~2%). Weakest
        // (SOC2) leads.
        expect(signals.frameworks[0].key).toBe('SOC2');
        expect(signals.frameworks[0].mapped).toBe(1);
        const iso = signals.frameworks.find((f) => f.key === 'ISO27001');
        expect(iso?.mapped).toBe(50);
        expect(iso?.total).toBe(93);

        // MAPPED AND IMPLEMENTED MUST DIFFER, and this is the assertion the
        // whole change exists for. 50 of ISO's 93 requirements have a control
        // linked (54%); only 20 of those controls are IMPLEMENTED (22%).
        // Reporting the first as "coverage" is what let a tenant who installed a
        // pack and did no work read 100%.
        expect(iso?.requirementsMappedPercent).toBe(54);
        expect(iso?.implemented).toBe(20);
        expect(iso?.requirementsImplementedPercent).toBe(22);

        // SOC2's single mapped control is NOT_STARTED: mapped but zero
        // implemented, the exact shape a freshly-installed pack produces.
        expect(signals.frameworks[0].requirementsMappedPercent).toBe(2);
        expect(signals.frameworks[0].implemented).toBe(0);
        expect(signals.frameworks[0].requirementsImplementedPercent).toBe(0);
    });
});

describe('gatherPostureSignals — rows the rollup must not count', () => {
    const control = (status: string, applicability = 'APPLICABLE') => ({
        status,
        applicability,
        exceptions: [] as Array<{ id: string }>,
    });

    it('skips a link with no framework and a framework the listing does not hold', async () => {
        mockLinkFindMany.mockResolvedValue([
            // No requirement row came back (a link whose requirement was dropped).
            { requirementId: 'orphan', applicability: null, requirement: null, control: control('IMPLEMENTED') },
            // A framework the tenant's listing does not carry.
            {
                requirementId: 'x-1',
                applicability: null,
                requirement: { frameworkId: 'fw-unlisted' },
                control: control('IMPLEMENTED'),
            },
            { requirementId: 'iso-1', applicability: null, requirement: { frameworkId: 'fw-iso' }, control: control('IMPLEMENTED') },
        ]);

        const signals = await gatherPostureSignals(makeRequestContext('ADMIN'));

        expect(signals.frameworks.map((f) => f.key)).toEqual(['ISO27001']);
        expect(signals.frameworks[0]).toMatchObject({ mapped: 1, implemented: 1, total: 93 });
    });

    it('leaves out a framework with no live requirements rather than dividing by zero', async () => {
        mockReqGroupBy.mockResolvedValue([{ frameworkId: 'fw-iso', _count: { _all: 93 } }]);
        mockLinkFindMany.mockResolvedValue([
            { requirementId: 'soc-1', applicability: null, requirement: { frameworkId: 'fw-soc' }, control: control('IMPLEMENTED') },
            { requirementId: 'iso-1', applicability: null, requirement: { frameworkId: 'fw-iso' }, control: control('IMPLEMENTED') },
        ]);

        const signals = await gatherPostureSignals(makeRequestContext('ADMIN'));

        expect(signals.frameworks.map((f) => f.key)).toEqual(['ISO27001']);
    });

    it("reads the link's own applicability before the control's, and an in-force exception", async () => {
        mockLinkFindMany.mockResolvedValue([
            // The control is implemented but the LINK marks the requirement not
            // applicable: neither a gap nor an achievement.
            {
                requirementId: 'iso-na',
                applicability: 'NOT_APPLICABLE',
                requirement: { frameworkId: 'fw-iso' },
                control: control('IMPLEMENTED'),
            },
            // Not implemented, but an in-force exception risk-accepts the gap.
            {
                requirementId: 'iso-ex',
                applicability: null,
                requirement: { frameworkId: 'fw-iso' },
                control: { status: 'NOT_STARTED', applicability: 'APPLICABLE', exceptions: [{ id: 'ex-1' }] },
            },
            // A control read without its exceptions relation still counts.
            {
                requirementId: 'iso-ok',
                applicability: null,
                requirement: { frameworkId: 'fw-iso' },
                control: { status: 'IMPLEMENTED', applicability: 'APPLICABLE' },
            },
        ]);

        const signals = await gatherPostureSignals(makeRequestContext('ADMIN'));
        const iso = signals.frameworks.find((f) => f.key === 'ISO27001')!;

        // Three mapped, and only the plain implemented one counts as done.
        expect(iso.mapped).toBe(3);
        expect(iso.implemented).toBe(1);
    });
});

describe('generateCompliancePostureSummary', () => {
    beforeEach(() => {
        mockGetPostureProvider.mockClear();
        // No settings row is the common case and reads as EXTERNAL, which is
        // the default `residencyTermsFrom` documents.
        mockSecSettings.mockReset();
        mockSecSettings.mockResolvedValue(null);
    });

    /**
     * #5192 — the factory can only honour a posture it is given.
     *
     * `getCompliancePostureProvider` took no tenant input, so a LOCAL_ONLY
     * tenant's posture snapshot went to the configured external model every day.
     * The factory's refusal is pinned in its own guard; what this asserts is the
     * half that guard cannot see — that the USECASE reads the tenant's posture
     * and passes it. An absent selection reads as EXTERNAL, so a caller that
     * forgets is a silent leak rather than a compile error.
     */
    it('passes the tenant AI-residency posture to the provider factory (#5192)', async () => {
        mockSecSettings.mockResolvedValue({
            aiResidency: 'LOCAL_ONLY',
            aiLocalBaseUrl: null,
            aiLocalModel: null,
        });

        await generateCompliancePostureSummary(makeRequestContext('ADMIN'));

        expect(mockGetPostureProvider).toHaveBeenCalledTimes(1);
        expect(mockGetPostureProvider.mock.calls[0][0]).toMatchObject({ residency: 'LOCAL_ONLY' });
    });

    it('keeps an audit workspace on the local stub: the provider factory is never asked', async () => {
        mockEdition.mockResolvedValueOnce('AUDIT');

        const result = await generateCompliancePostureSummary(makeRequestContext('ADMIN'));

        expect(mockGetPostureProvider).not.toHaveBeenCalled();
        expect(mockProviderGenerate).not.toHaveBeenCalled();
        expect(result.provider).toBe('stub');
        // The answer the product gives, not a degraded one.
        expect(result.isFallback ?? false).toBe(false);
    });

    it('hands the factory an UNDEFINED residency when the tenant has no settings row', async () => {
        await generateCompliancePostureSummary(makeRequestContext('ADMIN'));

        /*
            `undefined`, not 'EXTERNAL' — and the distinction is the contract.
            `residencyTermsFrom` returns `row?.aiResidency`, so an absent row
            resolves to `undefined` "throughout, which `resolveFlueModel` and
            `getProvider` both read as EXTERNAL" (its own words). The default
            therefore lives in the FACTORY, not the mapper, and this file
            asserts only that the usecase passes what it read.

            That the factory treats an absent selection as EXTERNAL is pinned
            separately, in
            tests/guards/every-ai-surface-honours-tenant-residency.test.ts —
            which matters, because "absent means external" is exactly why a
            surface that never passes residency leaks silently.
        */
        const selection = mockGetPostureProvider.mock.calls[0][0];
        expect(selection).toHaveProperty('residency');
        expect(selection?.residency).toBeUndefined();
    });

    it('runs signals → provider → guard → upsert and returns the result', async () => {
        const ctx = makeRequestContext('ADMIN');
        const result = await generateCompliancePostureSummary(ctx);

        expect(mockProviderGenerate).toHaveBeenCalledTimes(1);
        // Provider receives the aggregate signals.
        expect(mockProviderGenerate.mock.calls[0][0].controls.coveragePercent).toBe(75);

        // Upsert writes the guarded result to the tenant's row.
        expect(mockUpsert).toHaveBeenCalledTimes(1);
        const upsertArg = mockUpsert.mock.calls[0][0];
        expect(upsertArg.where).toEqual({ tenantId: 'tenant-1' });
        expect(upsertArg.create.postureLabel).toBe('ESTABLISHED');
        expect(upsertArg.update.maturityScore).toBe(68);

        expect(result.postureLabel).toBe('ESTABLISHED');
    });
});

describe('generateCompliancePostureSummary — what the provider leaves out', () => {
    it('stores the model the provider names', async () => {
        mockProviderGenerate.mockResolvedValue({
            postureLabel: 'STRONG',
            maturityScore: 90,
            summaryText: 'Strong.',
            advice: [],
            provider: 'anthropic',
            model: 'claude-test',
        });

        const result = await generateCompliancePostureSummary(makeRequestContext('ADMIN'));

        expect(result.model).toBe('claude-test');
        expect(mockUpsert.mock.calls[0][0].create.model).toBe('claude-test');
        expect(mockUpsert.mock.calls[0][0].update.model).toBe('claude-test');
    });
});

describe('toPostureDto', () => {
    function row(overrides: Partial<CompliancePostureSummary> = {}): CompliancePostureSummary {
        return {
            id: 'cps-1',
            tenantId: 'tenant-1',
            postureLabel: 'ESTABLISHED',
            maturityScore: 64,
            summaryText: 'Established posture.',
            adviceJson: [],
            signalsJson: {},
            provider: 'stub',
            model: null,
            generatedAt: new Date('2026-12-01T08:00:00.000Z'),
            createdAt: new Date('2026-12-01T08:00:00.000Z'),
            updatedAt: new Date('2026-12-01T08:00:00.000Z'),
            ...overrides,
        } as CompliancePostureSummary;
    }

    it('is null when the daily run has produced no row yet', () => {
        expect(toPostureDto(null)).toBeNull();
    });

    it('maps the row and renders the time as ISO text', () => {
        expect(toPostureDto(row({ model: 'claude-test' }))).toEqual({
            postureLabel: 'ESTABLISHED',
            maturityScore: 64,
            summaryText: 'Established posture.',
            advice: [],
            provider: 'stub',
            model: 'claude-test',
            generatedAt: '2026-12-01T08:00:00.000Z',
        });
    });

    it('reads a label it does not know as DEVELOPING', () => {
        expect(toPostureDto(row({ postureLabel: 'EXCELLENT' }))!.postureLabel).toBe('DEVELOPING');
    });

    it('reads advice that is not a list as no advice', () => {
        expect(toPostureDto(row({ adviceJson: { title: 'not a list' } }))!.advice).toEqual([]);
        expect(toPostureDto(row({ adviceJson: null }))!.advice).toEqual([]);
    });

    it('keeps only advice items with a title, defaulting priority and detail', () => {
        const dto = toPostureDto(
            row({
                adviceJson: [
                    null,
                    'a bare string',
                    { detail: 'no title' },
                    { title: 42, detail: 'title is not text' },
                    { title: '', detail: 'empty title' },
                    { title: 'Refresh evidence', detail: 'Three items are overdue.', priority: 'high' },
                    { title: 'Tidy policies', priority: 'low' },
                    { title: 'Map SOC 2', detail: 7, priority: 'urgent' },
                ],
            }),
        )!;

        expect(dto.advice).toEqual([
            { title: 'Refresh evidence', detail: 'Three items are overdue.', priority: 'high' },
            { title: 'Tidy policies', detail: '', priority: 'low' },
            { title: 'Map SOC 2', detail: '', priority: 'medium' },
        ]);
    });
});

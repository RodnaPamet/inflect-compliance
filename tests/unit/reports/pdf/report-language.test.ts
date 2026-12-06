/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * A report is in the exporter's language (#5996, owner decision 2026-11-28).
 *
 * PDF text cannot be read back out of a compressed buffer, so the words are
 * captured where they enter the document: the section, summary and table
 * helpers. The real layout still runs, so the shared labels are exercised too.
 */
const mockGetReports = jest.fn();
const sectionTitles: string[] = [];
const summaryLabels: string[] = [];
const tables: Array<{ headers: string[]; rows: Array<Record<string, string>>; totals?: Record<string, string> }> = [];

jest.mock('@/app-layer/usecases/report', () => ({ getReports: (...a: any[]) => mockGetReports(...a) }));
jest.mock('@/app-layer/usecases/risk-matrix-config', () => ({
    getRiskMatrixConfig: async () => ({ bands: [{ name: 'High', minScore: 8, maxScore: 25, color: '#ef4444' }] }),
}));
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: { tenant: { findUnique: async () => ({ name: 'Акме' }) } } }));
jest.mock('@/lib/pdf/sections', () => {
    const actual = jest.requireActual('@/lib/pdf/sections');
    return {
        ...actual,
        addSectionTitle: (doc: any, title: string) => { sectionTitles.push(title); return actual.addSectionTitle(doc, title); },
        addSummaryMetrics: (doc: any, metrics: Array<{ label: string }>) => {
            summaryLabels.push(...metrics.map((m) => m.label));
            return actual.addSummaryMetrics(doc, metrics);
        },
    };
});
jest.mock('@/lib/pdf/table', () => {
    const actual = jest.requireActual('@/lib/pdf/table');
    return {
        ...actual,
        renderTable: (doc: any, columns: Array<{ header: string }>, rows: any[], opts: any, totals?: { values: Record<string, string> }) => {
            tables.push({ headers: columns.map((c) => c.header), rows, totals: totals?.values });
            return actual.renderTable(doc, columns, rows, opts, totals);
        },
    };
});

import { generateRiskRegisterPdf } from '@/app-layer/reports/pdf/riskRegister';
import { exporterLocale } from '@/lib/pdf/wording';
import { makeRequestContext } from '../../../helpers/make-context';

const ctx = makeRequestContext('ADMIN');

beforeEach(() => {
    sectionTitles.length = 0;
    summaryLabels.length = 0;
    tables.length = 0;
    mockGetReports.mockResolvedValue({
        riskRegister: [
            {
                id: 'r1', title: 'Access to source code', threat: 'Insider', likelihood: 3, impact: 4, score: 12,
                treatment: 'Mitigate', owner: 'Unassigned', controls: 'A.8.4 Access to source code',
                treatmentDecision: 'TREAT', hasOwner: false,
                controlRefs: [{ code: 'A.8.4', name: 'Access to source code' }],
            },
            {
                id: 'r2', title: 'Our own risk', threat: null, likelihood: 1, impact: 1, score: 1,
                treatment: 'Untreated', owner: 'Ана', controls: '',
                treatmentDecision: null, hasOwner: true, controlRefs: [],
            },
        ],
    });
});

describe('the risk register follows the exporter\'s language', () => {
    it('a Bulgarian exporter gets Bulgarian headings, columns, values and catalogue text', async () => {
        await generateRiskRegisterPdf(ctx, { locale: 'bg' });
        expect(sectionTitles).toEqual(['Обобщение на рисковете', 'Регистър на рисковете']);
        expect(summaryLabels).toEqual(['Общо рискове', 'High (8–25)', 'Без третиране']);
        const [table] = tables;
        expect(table.headers).toEqual(['Риск', 'Заплаха', 'В×В', 'Оценка', 'Третиране', 'Отговорник', 'Контроли']);
        expect(table.rows[0]).toMatchObject({
            title: 'Достъп до изходен код',
            treatment: 'Смекчаване',
            owner: 'Без отговорник',
            controls: 'A.8.4 Достъп до изходен код',
        });
        // A person's own text is printed as written.
        expect(table.rows[1]).toMatchObject({ title: 'Our own risk', treatment: 'Без третиране', owner: 'Ана', threat: '—' });
        expect(table.totals).toMatchObject({ title: '2 риска общо', treatment: '1 без третиране' });
    });

    it('an English exporter gets the report as before', async () => {
        await generateRiskRegisterPdf(ctx, { locale: 'en' });
        expect(sectionTitles).toEqual(['Risk Summary', 'Risk Register']);
        expect(tables[0].rows[0]).toMatchObject({
            title: 'Access to source code',
            treatment: 'Mitigate',
            owner: 'Unassigned',
            controls: 'A.8.4 Access to source code',
        });
        expect(tables[0].totals).toMatchObject({ title: '2 risks total', score: 'Avg: 6.5', treatment: '1 untreated' });
    });

    it('no language named reads as English', async () => {
        await generateRiskRegisterPdf(ctx);
        expect(sectionTitles[0]).toBe('Risk Summary');
    });
});

describe('exporterLocale', () => {
    const req = (value?: string) => ({ cookies: { get: (n: string) => (n === 'inflect_locale' && value ? { value } : undefined) } });
    it('reads the language cookie the pages read', () => {
        expect(exporterLocale(req('bg'))).toBe('bg');
        expect(exporterLocale(req('en'))).toBe('en');
    });
    it('reads a missing or unknown value as English', () => {
        expect(exporterLocale(req())).toBe('en');
        expect(exporterLocale(req('xx'))).toBe('en');
    });
});

describe('the readiness reports\' framework labels follow it too', () => {
    it('an ISO framework reads as the Bulgarian interface words it', async () => {
        const { reportWording } = await import('@/lib/pdf/wording');
        const { auditReadinessLabels, gapAnalysisLabels } = await import('@/app-layer/reports/pdf/report-labels');
        const bg = await reportWording('bg');
        const iso = { frameworkName: 'ISO/IEC 27001 2022', hasStatementOfApplicability: true, requirementCount: 93 };
        expect(auditReadinessLabels(iso, bg).reportSubtitle).toBe('Декларация за приложимост — ISO/IEC 27001 2022');
        expect(gapAnalysisLabels(iso, 1, bg).reportSubtitle).toBe('ISO/IEC 27001 2022 — 1 установен пропуск');
        const soc2 = { frameworkName: 'SOC 2', hasStatementOfApplicability: false, requirementCount: 61 };
        expect(auditReadinessLabels(soc2, bg).tableSectionTitle).toBe('Изисквания');
        expect(gapAnalysisLabels(soc2, 4, bg).noGapsParagraph).toBe(
            'Всички изисквания на SOC 2 са напълно свързани и имат доказателства. Покритието е готово за одит.',
        );
    });
});

describe('the other exports follow it too', () => {
    it('the risk report CSV keeps its English contract and words its catalogue cells', async () => {
        const { renderCsv } = await import('@/app-layer/reports/risk-report-render');
        const { reportWording } = await import('@/lib/pdf/wording');
        const data = {
            title: 'Board pack', tenantName: 'Акме', generatedAt: '2026-11-28T10:00:00Z',
            totals: { totalRiskCount: 2, quantifiedCount: 1, totalAle: 1000, avgAle: 500, maxAle: 900 },
            var: null, appetite: null, bia: { withRto: 0, withRpo: 0, totalRevenueAtRisk: 0 },
            topRisks: [{ title: 'Access to source code', category: null, ale: 900, aleP90: null }],
        };
        const csv = renderCsv(data, await reportWording('bg')).toString('utf8');
        // The labels and headers are a data contract consumers parse (RQ3-4).
        expect(csv).toContain('Metric,Value');
        expect(csv).toContain('Risk,Category,ALE,Bad year (P90)');
        expect(csv).toContain('Достъп до изходен код,,900,');
        const english = renderCsv(data, await reportWording('en')).toString('utf8');
        expect(english).toContain('Metric,Value');
        expect(english).toContain('Access to source code,,900,');
    });

    it('the access review evidence is worded in the language it is given', async () => {
        const { generateAccessReviewPdf, populationCoverageStatement } = await import('@/app-layer/reports/pdf/accessReview');
        const { reportWording } = await import('@/lib/pdf/wording');
        const bg = await reportWording('bg');
        generateAccessReviewPdf({
            tenantName: 'Акме', campaignName: 'Q4', campaignDescription: null, scope: 'ALL',
            periodStartIso: null, periodEndIso: null, reviewerEmail: 'r@x.test', createdByEmail: 'c@x.test',
            closedByEmail: 'k@x.test', closedAtIso: '2026-11-28T10:00:00.000Z',
            decisions: [{
                subjectUserEmail: 'u@x.test', subjectUserName: null, snapshotRole: 'EDITOR' as any,
                snapshotMembershipStatus: 'ACTIVE' as any, decision: 'CONFIRM' as any,
                decidedAtIso: '2026-11-27T10:00:00.000Z', notes: null, modifiedToRole: null, executionOutcome: 'NO_CHANGE',
            }],
        }, bg);
        expect(sectionTitles).toEqual(['Данни за кампанията', 'Обобщение', 'Решения по потребител']);
        expect(summaryLabels).toContain('Потвърдени');
        expect(tables[0].headers[0]).toBe('Субект');
        expect(populationCoverageStatement('UNKNOWN', bg)).toMatch(/^Покритие на съвкупността: НЕПОТВЪРДЕНО\./);
    });

    it('a policy\'s classification is worded in the export\'s language', async () => {
        const { classificationLabel } = await import('@/lib/pdf/policyLayout');
        const { reportWording } = await import('@/lib/pdf/wording');
        expect(classificationLabel(await reportWording('bg'), 'CONFIDENTIAL')).toBe('Поверителна');
        expect(classificationLabel(await reportWording('en'), 'CONFIDENTIAL')).toBe('Confidential');
    });
});

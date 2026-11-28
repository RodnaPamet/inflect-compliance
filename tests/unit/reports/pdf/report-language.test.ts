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

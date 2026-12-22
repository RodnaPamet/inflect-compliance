/**
 * The risk report's PDF and board deck: which KPI cards appear (VaR and
 * appetite only when present), the category fallback, and the bad-year
 * register in English and in Bulgarian. Also the CSV's empty cells for a
 * portfolio with no averages and a simulation with no figures.
 */
const mockSummaries: Array<Array<{ label: string; value: unknown }>> = [];
const mockTables: Array<Array<Record<string, unknown>>> = [];

jest.mock('@/lib/pdf/sections', () => {
    const actual = jest.requireActual('@/lib/pdf/sections');
    return {
        ...actual,
        addSummaryMetrics: (doc: unknown, metrics: Array<{ label: string; value: unknown }>) => {
            mockSummaries.push(metrics);
            return actual.addSummaryMetrics(doc, metrics);
        },
    };
});
jest.mock('@/lib/pdf/table', () => {
    const actual = jest.requireActual('@/lib/pdf/table');
    return {
        ...actual,
        renderTable: (doc: unknown, columns: unknown, rows: Array<Record<string, unknown>>, ...rest: unknown[]) => {
            mockTables.push(rows);
            return actual.renderTable(doc, columns, rows, ...rest);
        },
    };
});

interface MockSlide { texts: string[]; tables: Array<Array<Array<{ text: string }>>> }
const mockSlides: MockSlide[] = [];
jest.mock('pptxgenjs', () => ({
    __esModule: true,
    default: class {
        layout = '';
        defineLayout(): void {}
        addSlide(): { addText: (t: string) => void; addTable: (rows: Array<Array<{ text: string }>>) => void } {
            const slide: MockSlide = { texts: [], tables: [] };
            mockSlides.push(slide);
            return {
                addText: (t: string) => { slide.texts.push(t); },
                addTable: (rows: Array<Array<{ text: string }>>) => { slide.tables.push(rows); },
            };
        }
        async write(): Promise<Buffer> { return Buffer.from('deck'); }
    },
}));

import { renderCsv, renderPdf, renderPptx, type ReportData } from '@/app-layer/reports/risk-report-render';
import { reportWording } from '@/lib/pdf/wording';

function fullData(): ReportData {
    return {
        currencySymbol: '$',
        title: 'Quarterly risk',
        tenantName: 'Acme',
        generatedAt: '2026-12-01T10:00:00.000Z',
        totals: { totalRiskCount: 4, quantifiedCount: 3, totalAle: 300000, avgAle: 100000, maxAle: 200000 },
        var: { mean: 150000, p95: 400000, p99: 600000 },
        appetite: { status: 'WITHIN', portfolioAle: 300000 },
        topRisks: [
            { title: 'Ransomware outage', category: null, ale: 200000, aleP90: 500000 },
            { title: 'Vendor breach', category: 'Third party', ale: 100000, aleP90: null },
            { title: 'Odd tail', category: 'Operations', ale: 50000, aleP90: Number.NaN },
        ],
        bia: { withRto: 2, withRpo: 1, totalRevenueAtRisk: 80000 },
    };
}

function bareData(): ReportData {
    return {
        title: 'Empty',
        tenantName: 'Acme',
        generatedAt: '2026-12-01T10:00:00.000Z',
        totals: { totalRiskCount: 0, quantifiedCount: 0, totalAle: 0, avgAle: null, maxAle: null },
        var: null,
        appetite: null,
        topRisks: [{ title: 'Unmeasured', category: 'Operations', ale: Number.NaN, aleP90: null }],
        bia: { withRto: 0, withRpo: 0, totalRevenueAtRisk: 0 },
    };
}

beforeEach(() => {
    mockSummaries.length = 0;
    mockTables.length = 0;
    mockSlides.length = 0;
});

describe('renderCsv', () => {
    it('leaves averages and simulation figures empty when they are unknown', async () => {
        const data: ReportData = { ...bareData(), var: { mean: null, p95: null, p99: null } };
        const lines = renderCsv(data, await reportWording('en')).toString('utf8').split('\n');
        expect(lines).toContain('Average ALE,');
        expect(lines).toContain('Max single ALE,');
        expect(lines).toContain('Mean ALE (Monte Carlo),');
        expect(lines).toContain('VaR-95,');
        expect(lines).toContain('VaR-99,');
    });
});

describe('renderPdf', () => {
    it('adds the VaR and appetite cards when present and words the tail in English', async () => {
        const w = await reportWording('en');
        const pdf = await renderPdf(fullData(), w);
        expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
        const labels = mockSummaries[0].map((m) => m.label);
        expect(labels).toContain(w.t('riskReport.var95'));
        expect(labels).toContain(w.t('riskReport.appetite'));
        expect(mockSummaries[0].find((m) => m.label === w.t('riskReport.appetite'))?.value).toBe('WITHIN');

        const rows = mockTables[0];
        expect(rows[0].category).toBe(w.t('layout.none'));
        expect(rows[0].ale).toContain('bad yr');
        expect(rows[1].category).toBe('Third party');
        expect(rows[1].ale).not.toContain('bad yr');
        expect(rows[2].ale).not.toContain('bad yr');
    });

    it('leaves out the VaR and appetite cards and uses the default currency', async () => {
        const w = await reportWording('en');
        await renderPdf(bareData(), w);
        const labels = mockSummaries[0].map((m) => m.label);
        expect(labels).not.toContain(w.t('riskReport.var95'));
        expect(labels).not.toContain(w.t('riskReport.appetite'));
        expect(String(mockSummaries[0][2].value)).toContain('€');
    });

    it('words the bad year itself in Bulgarian, and only where the tail exceeds the mean', async () => {
        const w = await reportWording('bg');
        await renderPdf(fullData(), w);
        const rows = mockTables[0];
        expect(rows[0].ale).not.toBe(rows[1].ale);
        expect(rows[0].ale).not.toContain('bad yr');
        expect(String(rows[0].ale)).toContain('$');
        expect(rows[1].ale).not.toContain('bad yr');
        expect(String(rows[2].ale)).toContain('$');
    });
});

describe('renderPptx', () => {
    it('lays out the VaR, appetite and revenue cards and the top-risk rows', async () => {
        const w = await reportWording('en');
        const out = await renderPptx(fullData(), w);
        expect(out.toString('utf8')).toBe('deck');
        expect(mockSlides).toHaveLength(3);
        expect(mockSlides[0].texts).toEqual(['Quarterly risk', 'Acme · 2026-12-01']);
        const kpis = mockSlides[1].texts;
        expect(kpis).toContain(w.t('riskReport.var95'));
        expect(kpis).toContain(w.t('riskReport.var99'));
        expect(kpis).toContain(w.t('riskReport.appetite'));
        expect(kpis).toContain('WITHIN');
        const table = mockSlides[2].tables[0];
        expect(table).toHaveLength(4);
        expect(table[1][1].text).toBe(w.t('layout.none'));
        expect(table[1][2].text).toContain('bad yr');
        expect(table[2][1].text).toBe('Third party');
    });

    it('leaves out the VaR and appetite cards when there is no simulation or appetite', async () => {
        const w = await reportWording('bg');
        await renderPptx(bareData(), w);
        const kpis = mockSlides[1].texts;
        expect(kpis).not.toContain(w.t('riskReport.var95'));
        expect(kpis).not.toContain(w.t('riskReport.appetite'));
        expect(kpis).toContain(w.t('riskReport.revenueAtRisk'));
        expect(mockSlides[2].tables[0]).toHaveLength(2);
    });
});

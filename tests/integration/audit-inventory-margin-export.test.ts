/**
 * A margin's two files (Infleqt Audit 8e): the Excel file and the profitability report, over the
 * worked example of the exceptions (8b), in both languages, each holding the figures the run page
 * shows; and who is refused them.
 */
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal } from '../helpers/inventory-world';
import { makeMarginRun, type MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { concludeMarginRun, decideMarginResult } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { exportMarginRun, marginSheets, marginWorkbookWords, readMarginBook } from '@/app-layer/usecases/audit-inventory-margin-export';
import { marginText } from '@/lib/audit-inventory/margin-text';
import { marginReportContent, printMarginRun } from '@/app-layer/usecases/audit-inventory-margin-print';
import { ConcludeInventoryCountSchema, DecideMarginResultSchema, MakeMarginRunSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { reportWording } from '@/lib/pdf/wording';
import type { ReportBlock } from '@/lib/pdf/sectioned-report';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, COMPLIANCE, at, ctxOf, dataset } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

type Line = Partial<Record<'itemCode' | 'onDate' | 'quantity' | 'amount' | 'costAmount' | 'productGroup', string | null>>;

/**
 * The exceptions' worked example (8b). Together 600 of revenue for 443 of cost: 157, 26.2%.
 * January 450 for 343, 107, 23.8%; February 150 for 100, 50, 33.3%.
 */
const EXCEPTIONS: readonly Line[] = [
    { itemCode: 'L', onDate: '2025-01-10', quantity: '1', amount: '10', costAmount: '12' },
    { itemCode: 'T', onDate: '2025-01-10', quantity: '1', amount: '100', costAmount: '97' },
    { itemCode: 'E', onDate: '2025-01-10', quantity: '1', amount: '100', costAmount: '95' },
    { itemCode: 'Z', onDate: '2025-01-10', quantity: '1', amount: '10', costAmount: '10' },
    { itemCode: 'M', onDate: '2025-01-10', quantity: '1', amount: '10', costAmount: '4' },
    { itemCode: 'M', onDate: '2025-01-11', quantity: '1', amount: '10', costAmount: '11' },
    { itemCode: 'R', onDate: '2025-01-10', quantity: '2', amount: '20', costAmount: '8' },
    { itemCode: 'R', onDate: '2025-01-11', quantity: '-1', amount: '-10', costAmount: '-4' },
    { itemCode: 'S', onDate: '2025-01-10', quantity: '1', amount: '100', costAmount: '60' },
    { itemCode: 'S', onDate: '2025-02-10', quantity: '1', amount: '50', costAmount: '40' },
    { itemCode: 'S2', onDate: '2025-01-10', quantity: '1', amount: '100', costAmount: '50' },
    { itemCode: 'S2', onDate: '2025-02-10', quantity: '1', amount: '100', costAmount: '60' },
];
const NOTE = 'A January offer the client showed us';
const CONCLUSION = 'Thin margins explained by the client’s offers.';

/** The worked example, with one decision and a conclusion. */
async function decidedMargin(): Promise<MarginRunView> {
    const datasetId = await dataset('SALES_LINES', EXCEPTIONS, { label: 'Sales', from: '2025-01-01', day: '2025-02-28', vatIncluded: false, currency: 'EUR' });
    const run = await makeMarginRun(
        ctxOf(),
        MakeMarginRunSchema.parse({
            auditId: at[A]!.audit,
            procedure: 'MARGIN',
            datasetId,
            period: 'MONTH',
            groups: null,
            vatRate: null,
            purchases: null,
            thinPercent: '5',
            sharpPoints: '10',
            commandKey: randomUUID(),
        }),
    );
    const decided = await decideMarginResult(
        ctxOf(),
        run.id,
        DecideMarginResultSchema.parse({ outcome: 'THIN', rank: 1, after: 0, code: 'PROMOTION_OR_DISCOUNT', explained: '1.5', note: NOTE, commandKey: randomUUID() }),
    );
    return concludeMarginRun(ctxOf(), run.id, ConcludeInventoryCountSchema.parse({ conclusion: CONCLUSION, standsOn: decided.run.standsOn, after: decided.run.lastSignOff, commandKey: randomUUID() }));
}

async function textOf(bytes: Uint8Array): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.keys(zip.files).filter((name) => name.startsWith('xl/') && !zip.files[name]!.dir);
    return (await Promise.all(names.map((name) => zip.file(name)!.async('string')))).join('\n');
}

const table = (blocks: ReportBlock[], at: number) => {
    const found = blocks.filter((block): block is Extract<ReportBlock, { kind: 'table' }> => block.kind === 'table')[at];
    if (!found) throw new Error(`no table ${at}`);
    return found.rows;
};

describe('a margin’s Excel file and report', () => {
    it('hold the figures the page shows, in the exporter’s language, and change nothing', async () => {
        const run = await decidedMargin();
        expect(run.can.export).toBe(true);
        for (const locale of ['en', 'bg'] as const) {
            const { bytes, fileName } = await exportMarginRun(ctxOf(), run.id, locale);
            expect(fileName).toBe(`margin-${run.number}.xlsx`);
            const text = await textOf(bytes);
            expect(text).not.toContain('<f>');
            for (const said of ['<v>600</v>', '<v>443</v>', '<v>157</v>', '<v>26.2</v>', '<v>450</v>', '<v>343</v>', '<v>107</v>', '<v>23.8</v>', '<v>33.3</v>', NOTE, CONCLUSION, 'S2'])
                expect(text).toContain(said);
            expect(text).toContain(locale === 'en' ? 'Product periods' : 'Продукти по периоди');
            // 8H: the reconciliation sheet and the Summary's row, every check matching.
            expect(text).toContain(locale === 'en' ? 'Reconciliation' : 'Равнение');
            expect(text.split(locale === 'en' ? '>Matches<' : '>Съвпада<').length - 1).toBeGreaterThanOrEqual(5);
        }

        const book = await readMarginBook(ctxOf(), run.id);
        expect(book.rows.LISTED.map(({ code }) => code)).toEqual(['S2', 'S', 'E', 'T', 'M', 'L', 'R', 'Z']);
        const en = marginReportContent(book, { wording: await reportWording('en'), tRun: await workspaceTranslator('en', 'auditProfitability') });
        const [, whole, reconciled, periods, , found, , conclusion] = en;
        expect(reconciled!.blocks[0]).toEqual({ kind: 'text', text: 'Every figure reconciles to the sales file and adds up, to the cent. Compared exactly, to the millionth, and shown to the cent.' });
        expect(table(reconciled!.blocks, 0).map(({ run: made, against, state }) => [made, against, state])).toEqual([
            ['12 lines', '12 lines', 'Matches'],
            ['12 lines, 600.00 EUR', '12 lines, 600.00 EUR', 'Matches'],
            ['12 lines, 443.00 EUR', '12 lines, 443.00 EUR', 'Matches'],
            ['12 lines, 600.00 EUR', '12 lines, 600.00 EUR', 'Matches'],
            ['12 lines, 600.00 EUR', '12 lines, 600.00 EUR', 'Matches'],
        ]);
        expect(whole!.blocks[0]).toEqual({
            kind: 'metrics',
            metrics: [
                { label: 'Revenue', value: '600.00 EUR' },
                { label: 'Cost', value: '443.00 EUR' },
                { label: 'Margin', value: '157.00 EUR' },
                { label: 'Margin %', value: '26.2%' },
            ],
        });
        expect(table(periods!.blocks, 0).map(({ name, revenue, margin, rate }) => [name, revenue, margin, rate])).toEqual([
            ['January 2025', '450.00 EUR', '107.00 EUR', '23.8%'],
            ['February 2025', '150.00 EUR', '50.00 EUR', '33.3%'],
        ]);
        expect(table(found!.blocks, 0).map(({ items, shortfall }) => [items, shortfall])).toEqual([
            ['1', '2.00 EUR'],
            ['2', '3.00 EUR'],
            ['2', '2.50 EUR'],
            ['2', '-20.00 EUR'],
        ]);
        // The thin products, the first of them decided.
        expect(table(found!.blocks, 3).map(({ product, decision }) => [product, decision])).toEqual([
            ['T', 'A promotion or discount'],
            ['Z', 'Not decided'],
        ]);
        expect(conclusion!.blocks).toContainEqual({ kind: 'text', text: CONCLUSION });

        const bg = marginReportContent(book, { wording: await reportWording('bg'), tRun: await workspaceTranslator('bg', 'auditProfitability') });
        expect(bg[1]!.blocks[0]).toMatchObject({ metrics: [{ value: '600,00 EUR' }, { value: '443,00 EUR' }, { value: '157,00 EUR' }, { value: '26,2%' }] });

        for (const locale of ['en', 'bg'] as const) {
            const { pdf, fileName } = await printMarginRun(ctxOf(), run.id, await reportWording(locale));
            expect(fileName).toBe(`margin-${run.number}.pdf`);
            expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
            expect(pdf.length).toBeGreaterThan(5_000);
        }
        const exported = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: run.id, action: 'INVENTORY_EXPORTED' }, select: { detailsJson: true } });
        expect(exported.map(({ detailsJson }) => (detailsJson as { what: string }).what).sort()).toEqual(['MARGIN_REPORT', 'MARGIN_REPORT', 'MARGIN_WORKBOOK', 'MARGIN_WORKBOOK']);
    });

    it('write every figure as the page writes it, in both languages (8H)', async () => {
        const run = await decidedMargin();
        const book = await readMarginBook(ctxOf(), run.id);
        const { currency } = book.view.list;
        for (const locale of ['en', 'bg'] as const) {
            const page = marginText(locale);
            const sections = marginReportContent(book, { wording: await reportWording(locale), tRun: await workspaceTranslator(locale, 'auditProfitability') });
            const [, whole, , periods, , , products] = sections;
            const all = book.view.figures.all;
            expect(whole!.blocks[0]).toMatchObject({ metrics: [{ value: page.cents(all.revenue, currency) }, { value: page.cents(all.cost, currency) }, { value: page.cents(all.margin!, currency) }, { value: page.rate(all).text }] });
            expect(table(periods!.blocks, 0).map(({ revenue, rate }) => [revenue, rate])).toEqual(book.view.figures.periods.map((period) => [page.cents(period.revenue, currency), page.rate(period).text]));
            expect(table(products!.blocks, 0).map(({ revenue, rate }) => [revenue, rate])).toEqual(book.rows.LISTED.map((row) => [page.cents(row.revenue, currency), page.rate(row).text]));
            // The workbook holds each of those amounts as the number the page rounds.
            const sheets = marginSheets(book, await marginWorkbookWords(locale));
            const periodRows = sheets.find(({ name }) => name === (locale === 'en' ? 'Periods' : 'Периоди'))!.rows;
            expect(periodRows.map((row) => row.filter((cell) => typeof cell === 'number'))).toEqual(
                book.view.figures.periods.map((period) => expect.arrayContaining([Number(period.revenue), Number(period.cost), Number(period.margin), Number(page.rate(period).text!.replaceAll(',', '.').replaceAll('%', ''))])),
            );
        }
    });

    it('are refused without fieldwork, outside the audit edition and for what is not a margin', async () => {
        const run = await decidedMargin();
        expect(await refusal(exportMarginRun(ctxOf(A, Role.READER), run.id, 'en'))).toEqual([403, expect.anything()]);
        expect(await refusal(printMarginRun(ctxOf(A, Role.READER), run.id, await reportWording('en')))).toEqual([403, expect.anything()]);
        expect(await refusal(exportMarginRun(ctxOf(COMPLIANCE), run.id, 'en'))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await refusal(printMarginRun(ctxOf(COMPLIANCE), run.id, await reportWording('en')))).toEqual([403, 'NOT_IN_EDITION']);
        expect((await refusal(printMarginRun(ctxOf(), randomUUID(), await reportWording('en'))))?.[0]).toBe(404);
    });
});

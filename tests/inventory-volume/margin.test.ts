/**
 * Infleqt Audit 8H: a margin holds at a million sales lines. Not part of the suite: it takes
 * minutes and measures time, not behaviour. Run it by hand, against the test database:
 *
 *     JEST_INVENTORY_VOLUME=1 npm run test:inventory-volume -- margin
 *     JEST_INVENTORY_VOLUME=1 MARGIN_VOLUME_LINES=100000 npm run test:inventory-volume -- margin
 *
 * It imports `MARGIN_VOLUME_LINES` sales lines (a million by default) of a fifth as many products
 * in forty groups over the twelve months of 2025, a quarter of them without a cost of their own,
 * and a file of purchase costs, through the real loader and summaries. It works out a margin by
 * month with its exceptions, times every read the margin's pages make and both of its files,
 * each through its usecase as a member of the audit firm under row security, and prints one line
 * for each. It fails when a page takes longer than `PAGE_BUDGET_MS`, and when the margin does
 * not reconcile to the file it was made from. The figures it printed last are in
 * `docs/implementation-notes/2027-01-02-audit-profitability-hardening.md`.
 */
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { inventoryWorld } from '../helpers/inventory-world';
import { MakeMarginRunSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { getMarginRun, listMarginResults, listMarginRuns, makeMarginRun } from '@/app-layer/usecases/audit-inventory-margin';
import { exportMarginRun } from '@/app-layer/usecases/audit-inventory-margin-export';
import { printMarginRun } from '@/app-layer/usecases/audit-inventory-margin-print';
import { reportWording } from '@/lib/pdf/wording';

const LINES = Number(process.env.MARGIN_VOLUME_LINES ?? 1_000_000);
const PRODUCTS = Math.max(1, Math.floor(LINES / 5));
/** What a person waits for when a page or a part of one opens. */
const PAGE_BUDGET_MS = 2_000;

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(3 * 60 * 60 * 1000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset } = world;
const audit = () => at[A]!.audit;

const measured: Array<{ read: string; ms: number; kind: 'page' | 'calculation' | 'load' | 'file' }> = [];
async function timed<T>(read: string, kind: (typeof measured)[number]['kind'], work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    const answer = await work();
    const ms = Math.round(performance.now() - started);
    measured.push({ read, ms, kind });
    process.stdout.write(`[margin-volume] ${kind.padEnd(11)} ${String(ms).padStart(8)} ms  ${read}\n`);
    return answer;
}

const code = (i: number) => `P${String(i).padStart(7, '0')}`;
const day = (month: number, of: number) => `2025-${String(month).padStart(2, '0')}-${String(1 + (of % 28)).padStart(2, '0')}`;
/** In quarters and halves, so every product below is exact. */
const priceOf = (i: number) => 4 + (i % 89) / 4;
/** To the cent: a float product such as 4.25 × 0.97 carries noise past the six places a file may have. */
const costOf = (i: number) => Math.round(priceOf(i) * [0.5, 0.8, 0.97, 1.1][i % 4]! * 100) / 100;
const text = (value: number) => String(value);

beforeAll(world.make);
afterAll(async () => {
    process.stdout.write(`[margin-volume] ${LINES} sales lines, ${PRODUCTS} products\n`);
    for (const { read, ms, kind } of measured) process.stdout.write(`| ${read} | ${kind} | ${ms} ms |\n`);
    await world.clear();
    await prisma.$disconnect();
});

it(`holds at ${LINES} sales lines`, async () => {
    // Each product sold in five months; one line in four carries no cost of its own, one in forty is a return.
    const sales = await timed('load and add up the sales', 'load', () =>
        dataset(
            'SALES_LINES',
            Array.from({ length: LINES }, (_, n) => {
                const i = n % PRODUCTS;
                const month = 1 + ((Math.floor(n / PRODUCTS) * 2 + i) % 12);
                const quantity = n % 40 === 0 ? -1 : 1 + (n % 9);
                return {
                    itemCode: code(i),
                    itemName: `Product ${i}`,
                    productGroup: `G${i % 40}`,
                    unit: 'pcs',
                    onDate: day(month, n),
                    quantity: text(quantity),
                    unitPrice: text(priceOf(i)),
                    ...(n % 4 === 3 ? {} : { unitCost: text(costOf(i)) }),
                };
            }),
            { label: 'Sales', from: '2025-01-01', day: '2025-12-31', vatIncluded: false },
        ),
    );
    // What was bought of each product in each month it sold in, for the lines without a cost.
    const purchases = await timed('load and add up the purchase costs', 'load', () =>
        dataset(
            'PURCHASE_COSTS',
            Array.from({ length: PRODUCTS * 5 }, (_, n) => {
                const i = n % PRODUCTS;
                const month = 1 + ((Math.floor(n / PRODUCTS) * 2 + i) % 12);
                return { itemCode: code(i), onDate: day(month, n), quantity: '10', unitCost: text(costOf(i)), unit: 'pcs' };
            }),
            { label: 'Purchases', from: '2025-01-01', day: '2025-12-31' },
        ),
    );

    const page = <T>(read: string, work: () => Promise<T>) => timed(read, 'page', work);
    const run = await timed('a margin by month, with its exceptions', 'calculation', () =>
        makeMarginRun(
            ctxOf(),
            MakeMarginRunSchema.parse({
                auditId: audit(),
                procedure: 'MARGIN',
                datasetId: sales,
                period: 'MONTH',
                groups: null,
                vatRate: null,
                purchases: { datasetId: purchases, includesVat: false, vatRate: null },
                thinPercent: '5',
                sharpPoints: '10',
                commandKey: randomUUID(),
            }),
        ),
    );
    // It reads every line once: every figure is held to what the import summed of the file.
    expect(run.reconciled.state).toBe('MATCH');
    expect(run.figures.all.lines).toBe(LINES);

    await page('the list of margins', () => listMarginRuns(ctxOf(), audit()));
    const view = await page('one margin: the whole, the periods, the groups, the reconciliation', () => getMarginRun(ctxOf(), run.id));
    expect(view.reconciled.state).toBe('MATCH');
    const first = await page('the products, a page', () => listMarginResults(ctxOf(), run.id, { outcome: 'LISTED' }));
    await page('the products, the next page', () => listMarginResults(ctxOf(), run.id, { outcome: 'LISTED', after: first.nextAfter ?? undefined }));
    await page('one product group, a page of its products', () => listMarginResults(ctxOf(), run.id, { outcome: 'LISTED', group: '=G7' }));
    for (const outcome of ['NEGATIVE', 'BELOW_COST', 'THIN', 'SHARP_MOVE'] as const) {
        await page(`an exception, a page: ${outcome}`, () => listMarginResults(ctxOf(), run.id, { outcome }));
    }

    // Its two files: every product listed and every exception kept, and the report.
    const workbook = await timed('the Excel file, every product and exception', 'file', () => exportMarginRun(ctxOf(), run.id, 'en'));
    expect(workbook.bytes.byteLength).toBeGreaterThan(0);
    const report = await timed('the PDF report', 'file', async () => printMarginRun(ctxOf(), run.id, await reportWording('en')));
    expect(report.pdf.subarray(0, 4).toString()).toBe('%PDF');

    const slow = measured.filter(({ kind, ms }) => kind === 'page' && ms > PAGE_BUDGET_MS);
    expect(slow).toEqual([]);
});

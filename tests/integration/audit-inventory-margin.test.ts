/**
 * Margin per product and period (Infleqt Audit 8a), over real datasets: figures worked by
 * hand, the cost from purchases, VAT, and what the run refuses.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
jest.mock('@/lib/audit-inventory/runs', () => ({ ...jest.requireActual('@/lib/audit-inventory/runs'), CALCULATIONS_AN_HOUR: 100_000 }));

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal } from '../helpers/inventory-world';
import { listMarginResults, listMarginRuns, makeMarginRun, type MarginResultRow, type MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { MakeMarginRunSchema, type MakeMarginRunInput } from '@/app-layer/schemas/audit-inventory.schemas';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { LEV_FOR_ONE_EURO } from '@/lib/audit-inventory/valuation';
import { marginPlainly, type PlainPurchase, type PlainSale } from '../helpers/margin-reference';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

type Line = Partial<Record<'itemCode' | 'onDate' | 'quantity' | 'unitPrice' | 'amount' | 'unitCost' | 'costAmount' | 'itemName' | 'productGroup' | 'unit', string | null>>;

const sales = (lines: readonly Line[], options: { from?: string | null; day?: string; vatIncluded?: boolean | null; currency?: string } = {}) =>
    dataset('SALES_LINES', lines, { label: 'Sales', from: options.from === undefined ? '2025-01-01' : options.from, day: options.day ?? '2025-02-28', vatIncluded: options.vatIncluded ?? false, currency: options.currency });
const purchases = (lines: readonly Line[], options: { currency?: string } = {}) => dataset('PURCHASE_COSTS', lines, { label: 'Purchases', from: '2025-01-01', day: '2025-02-28', currency: options.currency });

const make = (datasetId: string, choices: Partial<Omit<MakeMarginRunInput, 'auditId' | 'procedure' | 'datasetId' | 'commandKey'>> = {}): Promise<MarginRunView> =>
    makeMarginRun(ctxOf(), MakeMarginRunSchema.parse({ auditId: at[A]!.audit, procedure: 'MARGIN', datasetId, period: 'MONTH', groups: null, vatRate: null, purchases: null, commandKey: randomUUID(), ...choices }));

async function rowsOf(runId: string): Promise<Map<string, MarginResultRow>> {
    const rows: MarginResultRow[] = [];
    for (let after: string | undefined = undefined; ; ) {
        const page: Awaited<ReturnType<typeof listMarginResults>> = await listMarginResults(ctxOf(), runId, { outcome: 'LISTED', after });
        rows.push(...page.rows);
        if (page.nextAfter === null) return new Map(rows.map((row) => [row.code, row]));
        after = page.nextAfter;
    }
}

/**
 * Worked by hand. A (G1) sold 10 at 5 costing 3 in January, took 2 back (−10, cost −6), and
 * sold 4 for 24 costing 16 in February. B (G2) sold 3 for 30 in January with no cost on the
 * line; January's purchases of B are 10 for 60 and 5 at 8, so 15 for 100, and 3 of them cost
 * 20. C, with no group, sold 1 for 9 in February, and nothing says what it cost.
 */
const EXAMPLE: readonly Line[] = [
    { itemCode: 'A', onDate: '2025-01-10', quantity: '10', unitPrice: '5', unitCost: '3', productGroup: 'G1', itemName: 'Ябълки' },
    { itemCode: 'A', onDate: '2025-01-20', quantity: '-2', amount: '-10', costAmount: '-6', productGroup: 'G1' },
    { itemCode: 'A', onDate: '2025-02-05', quantity: '4', amount: '24', costAmount: '16', productGroup: 'G1', itemName: 'Ябълки червени' },
    { itemCode: 'B', onDate: '2025-01-15', quantity: '3', amount: '30', productGroup: 'G2' },
    { itemCode: 'C', onDate: '2025-02-10', quantity: '1', amount: '9' },
];
const BOUGHT: readonly Line[] = [
    { itemCode: 'B', onDate: '2025-01-02', quantity: '10', amount: '60' },
    { itemCode: 'B', onDate: '2025-01-25', quantity: '5', unitCost: '8' },
    // February's purchases of B say nothing of January's sales.
    { itemCode: 'B', onDate: '2025-02-01', quantity: '1', amount: '1000' },
];

describe('a margin worked by hand', () => {
    it('adds up each product and period, and takes a missing cost from the same period’s purchases', async () => {
        const run = await make(await sales(EXAMPLE), { purchases: { datasetId: await purchases(BOUGHT), includesVat: false, vatRate: null } });
        const rows = await rowsOf(run.id);
        expect([...rows.keys()]).toEqual(['A', 'B', 'C']);
        expect(rows.get('A')).toMatchObject({ rank: 1, name: 'Ябълки червени', group: 'G1', quantity: '12', revenue: '64', cost: '40', margin: '24', lines: 3, revenueLines: 3, costedLines: 3, purchaseCostedLines: 0 });
        expect(rows.get('A')!.periods).toEqual([
            { startOn: '2025-01-01', lines: 2, revenueLines: 2, costedLines: 2, purchaseCostedLines: 0, quantity: '8', revenue: '40', cost: '24', margin: '16' },
            { startOn: '2025-02-01', lines: 1, revenueLines: 1, costedLines: 1, purchaseCostedLines: 0, quantity: '4', revenue: '24', cost: '16', margin: '8' },
        ]);
        expect(rows.get('B')).toMatchObject({ rank: 2, revenue: '30', cost: '20', margin: '10', costedLines: 1, purchaseCostedLines: 1 });
        expect(rows.get('C')).toMatchObject({ rank: 3, group: null, revenue: '9', cost: '0', margin: null, lines: 1, costedLines: 0 });

        const { all, periods, groups, otherGroups, listed } = run.figures;
        expect(all).toMatchObject({ items: 3, groups: 3, lines: 5, costedLines: 4, purchaseCostedLines: 1, revenue: '103', cost: '60', margin: null });
        expect(periods).toEqual([
            { startOn: '2025-01-01', endOn: '2025-01-31', partial: false, lines: 3, revenueLines: 3, costedLines: 3, purchaseCostedLines: 1, quantity: '11', revenue: '70', cost: '44', margin: '26' },
            { startOn: '2025-02-01', endOn: '2025-02-28', partial: false, lines: 2, revenueLines: 2, costedLines: 1, purchaseCostedLines: 0, quantity: '5', revenue: '33', cost: '16', margin: null },
        ]);
        expect(groups.map(({ group, all: g }) => [group, g.revenue, g.margin])).toEqual([
            ['G1', '64', '24'],
            ['G2', '30', '10'],
            [null, '9', null],
        ]);
        expect(otherGroups).toBeNull();
        expect(listed).toBe(3);
        expect(run.sources).toEqual([expect.objectContaining({ role: 'PURCHASES' })]);
        expect(run.warnings).toEqual([]);
    });

    it('leaves the cost out without purchases, and says so by the lines', async () => {
        const run = await make(await sales(EXAMPLE));
        const rows = await rowsOf(run.id);
        expect(rows.get('B')).toMatchObject({ cost: '0', margin: null, costedLines: 0, purchaseCostedLines: 0 });
        expect(run.figures.periods[0]).toMatchObject({ costedLines: 2, cost: '24', margin: null });
    });

    it('takes VAT out of revenue, half away from zero per line', async () => {
        // 12 with 20% is 10; 0.07 with 20% is 0.058333… and so 0.058333; −0.07 is −0.058333.
        const run = await make(await sales([
            { itemCode: 'A', onDate: '2025-01-10', quantity: '1', amount: '12', costAmount: '4' },
            { itemCode: 'A', onDate: '2025-01-11', quantity: '1', amount: '0.07', costAmount: '0' },
            { itemCode: 'A', onDate: '2025-01-12', quantity: '-1', amount: '-0.07', costAmount: '0' },
        ], { vatIncluded: true }), { vatRate: '20' });
        expect((await rowsOf(run.id)).get('A')).toMatchObject({ revenue: '10', margin: '6' });
    });

    it('says which periods the sales cover only in part', async () => {
        const run = await make(await sales(EXAMPLE, { from: '2025-01-05', day: '2025-03-10' }), { period: 'QUARTER' });
        expect(run.figures.periods.map(({ startOn, endOn, partial, lines }) => [startOn, endOn, partial, lines])).toEqual([['2025-01-01', '2025-03-31', true, 5]]);
    });
});

describe('what a margin refuses', () => {
    it('asks for the VAT rate of sales that include it, and refuses one for sales that do not', async () => {
        expect(await refusal(make(await sales(EXAMPLE, { vatIncluded: true })))).toEqual([400, 'VAT_RATE_NEEDED']);
        expect(await refusal(make(await sales(EXAMPLE), { vatRate: '20' }))).toEqual([400, 'VAT_RATE_NOT_NEEDED']);
    });

    it('refuses sales with no cost on any line, without purchases', async () => {
        const id = await sales([{ itemCode: 'A', onDate: '2025-01-10', quantity: '1', amount: '12' }]);
        expect(await refusal(make(id))).toEqual([409, 'NO_COST']);
        const view = await listMarginRuns(ctxOf(), at[A]!.audit);
        expect(view.why).toBe('NO_COST');
        expect(view.choices.sales).toEqual([expect.objectContaining({ datasetId: id, hasCost: false, why: null })]);
    });

    it('says there are no sales, and refuses another kind of file', async () => {
        expect((await listMarginRuns(ctxOf(), at[A]!.audit)).why).toBe('NO_SALES');
        const bought = await purchases(BOUGHT);
        expect(await refusal(make(bought))).toEqual([400, 'WRONG_KIND_OF_DATA']);
    });

    it('refuses more than sixty periods, and a group the sales do not have', async () => {
        expect(await refusal(make(await sales(EXAMPLE, { from: '2015-01-01' })))).toEqual([400, 'TOO_MANY_PERIODS']);
        expect(await refusal(make(await sales(EXAMPLE), { groups: ['НЯМА'] }))).toEqual([400, 'GROUP_NOT_IN_SALES']);
    });
});

describe('the same as a plain walk over the lines', () => {
    /** A small generator with a seed, so a failure is the same failure again. */
    function random(seed: number) {
        let t = seed;
        return () => {
            t = (t + 0x6d2b79f5) | 0;
            let r = Math.imul(t ^ (t >>> 15), 1 | t);
            r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
            return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
        };
    }
    const decimal = (n: number) => String(Number(n.toFixed(2)));
    const UNITS = ['бр', 'кг', 'Бр.', null] as const;

    function world(seed: number): { sold: PlainSale[]; bought: PlainPurchase[] } {
        const next = random(seed);
        const pick = <T,>(of: readonly T[]) => of[Math.floor(next() * of.length)]!;
        const codes = Array.from({ length: 120 }, (_, i) => (i % 7 === 0 ? `Ж-${i}` : `K${String(i).padStart(3, '0')}`));
        const day = () => `2025-${String(1 + Math.floor(next() * 12)).padStart(2, '0')}-${String(1 + Math.floor(next() * 28)).padStart(2, '0')}`;
        const sold: PlainSale[] = Array.from({ length: 1500 }, () => {
            const quantity = next() < 0.1 ? -1 - Math.floor(next() * 3) : 1 + Math.floor(next() * 20);
            const price = 0.37 + next() * 40;
            const way = next();
            return {
                itemCode: pick(codes),
                onDate: day(),
                quantity: String(quantity),
                ...(way < 0.5 ? { unitPrice: decimal(price) } : { amount: decimal(price * quantity) }),
                ...(way < 0.3 ? { unitCost: decimal(price * 0.7) } : way < 0.6 ? { costAmount: decimal(price * quantity * 0.6) } : {}),
                productGroup: pick(['G1', 'G2', 'Група 3', null]),
                unit: pick(UNITS),
            };
        });
        const bought: PlainPurchase[] = Array.from({ length: 600 }, () => {
            const quantity = next() < 0.05 ? -2 : 1 + Math.floor(next() * 50);
            const cost = 0.11 + next() * 30;
            return { itemCode: pick(codes), onDate: day(), quantity: String(quantity), ...(next() < 0.5 ? { unitCost: decimal(cost) } : { amount: decimal(cost * quantity) }), unit: pick(UNITS) };
        });
        return { sold, bought };
    }

    it.each([
        ['months, without VAT', 1, 'MONTH', null, null, 'EUR'],
        ['quarters, VAT on both, purchases in levs', 2, 'QUARTER', '20', '9', 'BGN'],
        ['a year, VAT on the sales', 3, 'YEAR', '20', null, 'EUR'],
    ] as const)('%s', async (_name, seed, period, vatRate, purchaseVatRate, purchaseCurrency) => {
        const { sold, bought } = world(seed);
        const salesId = await dataset('SALES_LINES', sold, { label: 'Sales', from: '2025-01-01', day: '2025-12-31', vatIncluded: vatRate !== null, currency: 'EUR' });
        const boughtId = await dataset('PURCHASE_COSTS', bought, { label: 'Purchases', from: '2025-01-01', day: '2025-12-31', currency: purchaseCurrency });
        const run = await make(salesId, { period, vatRate, purchases: { datasetId: boughtId, includesVat: purchaseVatRate !== null, vatRate: purchaseVatRate } });
        const rate = purchaseCurrency === 'BGN' ? { up: '1', down: LEV_FOR_ONE_EURO } : { up: '1', down: '1' };
        const expected = marginPlainly(sold, bought, { period, vatRate, purchaseVatRate, ...rate });
        const rows = [...(await rowsOf(run.id)).values()];
        expect(rows.map(({ code, quantity, revenue, cost, margin, lines, revenueLines, costedLines, purchaseCostedLines, periods }) => ({ code, quantity, revenue, cost, margin, lines, revenueLines, costedLines, purchaseCostedLines, periods }))).toEqual(expected);
        expect(run.figures.all.items).toBe(expected.length);
        // What is compared is not nothing: costs from purchases, margins given and left out.
        expect(expected.length).toBeGreaterThan(100);
        expect(expected.some(({ purchaseCostedLines }) => purchaseCostedLines > 0)).toBe(true);
        const cells = expected.flatMap(({ periods }) => periods);
        expect(cells.some(({ margin }) => margin === null) && cells.some(({ margin }) => margin !== null)).toBe(true);
        // The periods and the groups add up to the whole, to the millionth.
        const sum = (values: readonly string[]) => fromMillionths(values.reduce((all, one) => all + toMillionths(one), BigInt(0)));
        expect(sum(run.figures.periods.map(({ revenue }) => revenue))).toBe(run.figures.all.revenue);
        expect(sum(run.figures.groups.map(({ all }) => all.cost))).toBe(run.figures.all.cost);
        expect(sum(expected.map(({ revenue }) => revenue))).toBe(run.figures.all.revenue);
        expect(run.warnings).toEqual(purchaseCurrency === 'BGN' ? ['LEV_AND_EURO_COMPARED'] : []);
    });
});

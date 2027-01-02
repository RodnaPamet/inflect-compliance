/**
 * Margin per product and period (Infleqt Audit 8a) and its exceptions (8b), over real
 * datasets: figures worked by hand, the cost from purchases, VAT, the exceptions and what is
 * decided about them, and what the run refuses.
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
import { getMarginRun, listMarginResults, listMarginRuns, makeMarginRun, type MarginResultRow, type MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { concludeMarginRun, decideMarginResult } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { raiseInventoryFollowUp } from '@/app-layer/usecases/audit-inventory-follow-ups';
import { ConcludeInventoryCountSchema, DecideMarginResultSchema, MakeMarginRunSchema, RaiseInventoryFollowUpSchema, type MakeMarginRunInput } from '@/app-layer/schemas/audit-inventory.schemas';
import { MARGIN_FOUND, type MarginOutcome } from '@/lib/audit-inventory/margin';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { LEV_FOR_ONE_EURO } from '@/lib/audit-inventory/valuation';
import { exceptionsPlainly, marginPlainly, type PlainPurchase, type PlainSale } from '../helpers/margin-reference';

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
    makeMarginRun(ctxOf(), MakeMarginRunSchema.parse({ auditId: at[A]!.audit, procedure: 'MARGIN', datasetId, period: 'MONTH', groups: null, vatRate: null, purchases: null, thinPercent: '5', sharpPoints: '10', commandKey: randomUUID(), ...choices }));

async function listOf(runId: string, outcome: MarginOutcome): Promise<MarginResultRow[]> {
    const rows: MarginResultRow[] = [];
    for (let after: string | undefined = undefined; ; ) {
        const page: Awaited<ReturnType<typeof listMarginResults>> = await listMarginResults(ctxOf(), runId, { outcome, after });
        rows.push(...page.rows);
        if (page.nextAfter === null) return rows;
        after = page.nextAfter;
    }
}
const rowsOf = async (runId: string) => new Map((await listOf(runId, 'LISTED')).map((row) => [row.code, row]));
const foundOf = async (runId: string, outcome: MarginOutcome) => (await listOf(runId, outcome)).map(({ code, rank, shortfall, belowCostLines, movedFromOn, movedToOn }) => ({ code, rank, shortfall, belowCostLines, movedFromOn, movedToOn }));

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

/**
 * A product group opened (8c), worked by hand over the example and D, which sold for 20 (cost 10)
 * in G1 in January and for 30 (cost 15) in G2 in February. G1 has the lines of A and D, G2 those
 * of B and D, so each has two products; D is listed under G2, where it was last sold.
 */
describe('a margin by product group', () => {
    const D: readonly Line[] = [
        { itemCode: 'D', onDate: '2025-01-12', quantity: '1', amount: '20', costAmount: '10', productGroup: 'G1' },
        { itemCode: 'D', onDate: '2025-02-12', quantity: '1', amount: '30', costAmount: '15', productGroup: 'G2' },
    ];
    const inGroup = async (runId: string, group: string) => {
        const page = await listMarginResults(ctxOf(), runId, { outcome: 'LISTED', group });
        return { codes: page.rows.map(({ code }) => code), listed: page.listed };
    };

    it('counts the products of each group, and lists each product under the group it was last sold in', async () => {
        const run = await make(await sales([...EXAMPLE, ...D]), { purchases: { datasetId: await purchases(BOUGHT), includesVat: false, vatRate: null } });
        expect(run.figures.groups.map(({ group, items, all: g }) => [group, items, g.revenue, g.margin])).toEqual([
            ['G1', 2, '84', '34'],
            ['G2', 2, '60', '25'],
            [null, 1, '9', null],
        ]);
        expect(run.figures.groups[0]!.periods.map(({ startOn, revenue, margin }) => [startOn, revenue, margin])).toEqual([
            ['2025-01-01', '60', '26'],
            ['2025-02-01', '24', '8'],
        ]);
        expect(await inGroup(run.id, '=G1')).toEqual({ codes: ['A'], listed: 1 });
        expect(await inGroup(run.id, '=G2')).toEqual({ codes: ['D', 'B'], listed: 2 });
        expect(await inGroup(run.id, '-')).toEqual({ codes: ['C'], listed: 1 });
        expect(await inGroup(run.id, '=G3')).toEqual({ codes: [], listed: 0 });
        // A group is a name, not a pattern.
        expect(await inGroup(run.id, '=G%')).toEqual({ codes: [], listed: 0 });
    });
});

/**
 * The exceptions, worked by hand, at 5% and 10 points. L sold for 10 what cost 12: a loss of 2,
 * and a line below its cost. T made 3 on 100, 2 short of 5. E made exactly 5 on 100, which is not
 * less. Z made nothing on 10, 0.5 short. M made 5 on 20, but one of its two lines sold for 10
 * what cost 11. R took back for 10 what cost 4, which is a return and no sale below cost. S went
 * from 40% in January to 20% in February: 10 made where 40% would have made 20. S2 went from 50%
 * to 40%, exactly 10 points.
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
const no = { belowCostLines: null, movedFromOn: null, movedToOn: null };

describe('the exceptions of a margin, worked by hand', () => {
    it('finds a loss, lines below cost, thin margins and sharp moves, the largest shortfall first', async () => {
        const run = await make(await sales(EXCEPTIONS));
        expect(await foundOf(run.id, 'NEGATIVE')).toEqual([{ code: 'L', rank: 1, shortfall: '2', ...no }]);
        expect(await foundOf(run.id, 'BELOW_COST')).toEqual([
            { code: 'L', rank: 1, shortfall: '2', ...no, belowCostLines: 1 },
            { code: 'M', rank: 2, shortfall: '1', ...no, belowCostLines: 1 },
        ]);
        expect(await foundOf(run.id, 'THIN')).toEqual([
            { code: 'T', rank: 1, shortfall: '2', ...no },
            { code: 'Z', rank: 2, shortfall: '0.5', ...no },
        ]);
        expect(await foundOf(run.id, 'SHARP_MOVE')).toEqual([
            { code: 'S', rank: 1, shortfall: '-10', belowCostLines: null, movedFromOn: '2025-01-01', movedToOn: '2025-02-01' },
            { code: 'S2', rank: 2, shortfall: '-10', belowCostLines: null, movedFromOn: '2025-01-01', movedToOn: '2025-02-01' },
        ]);
        expect(run.figures.found).toEqual({
            NEGATIVE: { items: 1, kept: 1, shortfall: '2' },
            BELOW_COST: { items: 2, kept: 2, shortfall: '3' },
            THIN: { items: 2, kept: 2, shortfall: '2.5' },
            SHARP_MOVE: { items: 2, kept: 2, shortfall: '-20' },
        });
        expect(run.parameters.thresholds).toEqual({ thinPercent: '5', sharpPoints: '10' });
        // Each exception row carries its product's figures and periods, as a listed one.
        const [s] = await listOf(run.id, 'SHARP_MOVE');
        expect(s).toMatchObject({ revenue: '150', cost: '100', margin: '50', periods: [expect.objectContaining({ startOn: '2025-01-01', margin: '40' }), expect.objectContaining({ startOn: '2025-02-01', margin: '10' })] });
    });

    it('moves by the auditor’s thresholds', async () => {
        const run = await make(await sales(EXCEPTIONS), { thinPercent: '3.5', sharpPoints: '15' });
        expect((await foundOf(run.id, 'THIN')).map(({ code, shortfall }) => [code, shortfall])).toEqual([
            ['T', '0.5'],
            ['Z', '0.35'],
        ]);
        expect((await foundOf(run.id, 'SHARP_MOVE')).map(({ code }) => code)).toEqual(['S']);
    });

    it('decides about a shortfall, concludes on it, and raises a finding from it', async () => {
        const run = await make(await sales(EXCEPTIONS));
        const decided = await decideMarginResult(ctxOf(), run.id, DecideMarginResultSchema.parse({ outcome: 'THIN', rank: 1, after: 0, code: 'PROMOTION_OR_DISCOUNT', explained: '1.5', note: 'A January offer the client showed us', commandKey: randomUUID() }));
        expect(decided.row).toMatchObject({ code: 'T', left: '0.5', decisions: [expect.objectContaining({ about: '2', explained: '1.5', code: 'PROMOTION_OR_DISCOUNT' })] });
        expect(decided.run.decided.THIN.items).toBe(1);
        // A move's shortfall has a sign; what is explained of it carries the same.
        const move = await decideMarginResult(ctxOf(), run.id, DecideMarginResultSchema.parse({ outcome: 'SHARP_MOVE', rank: 1, after: 0, code: 'COST_TIMING', explained: '4', note: 'February carried January’s freight', commandKey: randomUUID() }));
        expect(move.row).toMatchObject({ code: 'S', left: '-6', decisions: [expect.objectContaining({ about: '-10', explained: '-4' })] });
        expect(await refusal(decideMarginResult(ctxOf(), run.id, DecideMarginResultSchema.parse({ outcome: 'NEGATIVE', rank: 1, after: 0, code: 'OTHER', explained: '3', note: 'More than the loss', commandKey: randomUUID() })))).toEqual([400, 'EXPLAINED_TOO_MUCH']);
        expect((await listMarginResults(ctxOf(), run.id, { outcome: 'THIN', decided: 'no' })).rows.map(({ code }) => code)).toEqual(['Z']);
        expect(await refusal(listMarginResults(ctxOf(), run.id, { outcome: 'LISTED', decided: 'no' }))).toEqual([400, 'NOTHING_DECIDED']);

        const concluded = await concludeMarginRun(ctxOf(), move.run.id, ConcludeInventoryCountSchema.parse({ conclusion: 'Thin margins explained by the client’s offers.', standsOn: move.run.standsOn, after: move.run.lastSignOff, commandKey: randomUUID() }));
        expect(concluded.conclusions[0]!.figures.found.THIN).toEqual({ items: 2, shortfall: '2.5', decided: expect.objectContaining({ items: 1 }) });
        expect(concluded.conclusionOutOfDate).toBe(false);

        const raised = await raiseInventoryFollowUp(ctxOf(), RaiseInventoryFollowUpSchema.parse({ kind: 'FINDING', source: 'RESULT', runId: run.id, rows: [{ outcome: 'NEGATIVE', rank: 1 }], title: 'Sold below cost', description: 'L was sold for 10 and cost 12.', severity: 'MEDIUM', commandKey: randomUUID() }));
        expect(raised).toBeTruthy();
        expect(await refusal(raiseInventoryFollowUp(ctxOf(), RaiseInventoryFollowUpSchema.parse({ kind: 'FINDING', source: 'RESULT', runId: run.id, rows: [{ outcome: 'LISTED', rank: 1 }], title: 'Listed', description: 'Nothing to raise.', severity: 'LOW', commandKey: randomUUID() })))).toEqual([409, 'NOT_AN_EXCEPTION']);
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
            const itemCode = pick(codes);
            const always = codes.indexOf(itemCode) % 5 === 0;
            // By product, so that some lose on the whole and some are thin; by line a little, so that some lines sell below cost.
            const factor = [0.6, 0.7, 0.9, 0.97, 1.08][Math.floor(codes.indexOf(itemCode) / 5) % 5]! * pick([1, 1, 1.06]);
            return {
                itemCode,
                onDate: day(),
                quantity: String(quantity),
                ...(way < 0.5 ? { unitPrice: decimal(price) } : { amount: decimal(price * quantity) }),
                // Some products always have a cost, so that their margins are whole; some cost near or above the price.
                ...(way < 0.3 || always ? { unitCost: decimal(price * factor) } : way < 0.6 ? { costAmount: decimal(price * quantity * factor) } : {}),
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
        ['months, without VAT', 1, 'MONTH', null, null, 'EUR', MARGIN_FOUND],
        ['quarters, VAT on both, purchases in levs', 2, 'QUARTER', '20', '9', 'BGN', MARGIN_FOUND],
        // One period has no move, and with VAT taken out of the sales alone nothing is thin.
        ['a year, VAT on the sales', 3, 'YEAR', '20', null, 'EUR', ['NEGATIVE', 'BELOW_COST']],
    ] as const)('%s', async (_name, seed, period, vatRate, purchaseVatRate, purchaseCurrency, seen) => {
        const { sold, bought } = world(seed);
        const salesId = await dataset('SALES_LINES', sold, { label: 'Sales', from: '2025-01-01', day: '2025-12-31', vatIncluded: vatRate !== null, currency: 'EUR' });
        const boughtId = await dataset('PURCHASE_COSTS', bought, { label: 'Purchases', from: '2025-01-01', day: '2025-12-31', currency: purchaseCurrency });
        const run = await make(salesId, { period, vatRate, purchases: { datasetId: boughtId, includesVat: purchaseVatRate !== null, vatRate: purchaseVatRate } });
        const rate = purchaseCurrency === 'BGN' ? { up: '1', down: LEV_FOR_ONE_EURO } : { up: '1', down: '1' };
        const expected = marginPlainly(sold, bought, { period, vatRate, purchaseVatRate, ...rate });
        const rows = [...(await rowsOf(run.id)).values()];
        // Every exception, product by product, at the default thresholds and at others.
        const found = exceptionsPlainly(expected, run.figures.periods.map(({ startOn }) => startOn), run.parameters.thresholds!);
        for (const outcome of MARGIN_FOUND) {
            expect(await foundOf(run.id, outcome)).toEqual(found[outcome].map((one, i) => ({ ...one, rank: i + 1 })));
            expect(run.figures.found![outcome].items).toBe(found[outcome].length);
        }
        // What is compared is not nothing: every exception it can find is found.
        expect(seen.filter((outcome) => found[outcome].length === 0)).toEqual([]);
        expect(rows.map(({ code, quantity, revenue, cost, margin, lines, revenueLines, costedLines, purchaseCostedLines, periods }) => ({ code, quantity, revenue, cost, margin, lines, revenueLines, costedLines, purchaseCostedLines, periods }))).toEqual(expected.map(({ belowLines: _lines, belowBy: _by, ...item }) => item));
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
        // 8H: every line read once, and the sums as filed are the import's own, to the millionth, whatever VAT and purchases did.
        expect(run.reconciled.checks.map(({ check, state }) => [check, state])).toEqual(['LINES', 'REVENUE', 'OWN_COST', 'PERIODS', 'GROUPS'].map((check) => [check, 'MATCH']));
        expect(run.figures.filed!.lines).toBe(sold.length);
    });
});

describe('whether a margin reconciles to its sales file (8H)', () => {
    const sides = (run: MarginRunView) => Object.fromEntries(run.reconciled.checks.map((one) => [one.check, one.state === 'NOT_CHECKED' ? one.why : [one.state, one.run, one.against]]));

    it('holds the lines, the revenue as filed and the lines’ own cost to the import’s sums, and the parts to the whole', async () => {
        const run = await make(await sales(EXAMPLE));
        expect(run.reconciled.state).toBe('MATCH');
        // 50 − 10 + 24 + 30 + 9 = 103 on five lines; A's three lines carry their own cost, 30 − 6 + 16 = 40.
        expect(sides(run)).toEqual({
            LINES: ['MATCH', { lines: 5, amount: null }, { lines: 5, amount: null }],
            REVENUE: ['MATCH', { lines: 5, amount: '103' }, { lines: 5, amount: '103' }],
            OWN_COST: ['MATCH', { lines: 3, amount: '40' }, { lines: 3, amount: '40' }],
            PERIODS: ['MATCH', { lines: 5, amount: '103' }, { lines: 5, amount: '103' }],
            GROUPS: ['MATCH', { lines: 5, amount: '103' }, { lines: 5, amount: '103' }],
        });
    });

    it('holds revenue as filed, before VAT comes off, and the costs from purchases are not the file’s', async () => {
        const run = await make(await sales(EXAMPLE, { vatIncluded: true }), { vatRate: '20', purchases: { datasetId: await purchases(BOUGHT), includesVat: false, vatRate: null } });
        expect(run.figures.all.revenue).not.toBe('103');
        expect(run.figures.all.purchaseCostedLines).toBeGreaterThan(0);
        expect(run.reconciled.state).toBe('MATCH');
        expect(sides(run).REVENUE).toEqual(['MATCH', { lines: 5, amount: '103' }, { lines: 5, amount: '103' }]);
        expect(sides(run).OWN_COST).toEqual(['MATCH', { lines: 3, amount: '40' }, { lines: 3, amount: '40' }]);
    });

    it('says a margin of some groups is not held to the whole file', async () => {
        const run = await make(await sales(EXAMPLE), { groups: ['G1'] });
        expect(run.reconciled.state).toBe('NOT_CHECKED');
        expect(run.reconciled.checks.map((one) => [one.check, one.state === 'NOT_CHECKED' ? one.why : one.state])).toEqual([
            ['LINES', 'SOME_GROUPS'],
            ['REVENUE', 'SOME_GROUPS'],
            ['OWN_COST', 'SOME_GROUPS'],
            ['PERIODS', 'MATCH'],
            ['GROUPS', 'MATCH'],
        ]);
    });

    it('says so when the file’s total is a millionth away, and when a run kept nothing as filed', async () => {
        const salesId = await sales(EXAMPLE);
        const run = await make(salesId);
        // What a dataset established never changes, so its guard is stepped past, as only a test can.
        const past = (change: ReturnType<typeof prisma.$executeRaw>) => prisma.$transaction([prisma.$executeRaw`SET LOCAL session_replication_role = replica`, change]);
        await past(prisma.$executeRaw`UPDATE "AuditDataset" SET "valueTotal" = "valueTotal" + 0.000001 WHERE "id" = ${salesId}`);
        const read = await getMarginRun(ctxOf(), run.id);
        expect(read.reconciled.state).toBe('DIFFERS');
        expect(sides(read).REVENUE).toEqual(['DIFFERS', { lines: 5, amount: '103' }, { lines: 5, amount: '103.000001' }]);
        expect(sides(read).LINES).toEqual(['MATCH', { lines: 5, amount: null }, { lines: 5, amount: null }]);
        await past(prisma.$executeRaw`UPDATE "AuditInventoryRun" SET "figures" = "figures" - 'filed' WHERE "id" = ${run.id}`);
        const before = await getMarginRun(ctxOf(), run.id);
        expect(before.reconciled.state).toBe('NOT_CHECKED');
        expect(before.reconciled.checks.map((one) => (one.state === 'NOT_CHECKED' ? one.why : one.state))).toEqual(['MADE_BEFORE', 'MADE_BEFORE', 'MADE_BEFORE', 'MATCH', 'MATCH']);
    });
});

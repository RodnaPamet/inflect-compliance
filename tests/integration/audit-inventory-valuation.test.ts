/**
 * Comparing a stock list with prices, with purchase costs and with itself (Infleqt
 * Audit 7c), against a real database: the calculation. What is recorded about a run, and
 * who may, is `audit-inventory-runs.test.ts`.
 *
 *   - the worked examples of the design, V1 to V16, word for word, and more of the kind;
 *   - the SQL says what a plain walk over the lines says, on random data, and each listed
 *     figure comes out again when it is worked out from the files step by step;
 *   - rounding at its edges, and amounts a binary number would lose digits of.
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
import { valuePlainly, type Plain, type PlainRun } from '../helpers/inventory-valuation-reference';
import { VALUATION_OUTCOMES, percentOf, signsFor, type ValuationOutcome, type ValuationSign } from '@/lib/audit-inventory/valuation';
import { purchaseSteps, sellingSteps } from '@/lib/audit-inventory/valuation-steps';
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { listInventoryResults, makeInventoryRun, type ResultRow, type RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { MakeInventoryRunSchema, type MakeInventoryRunInput } from '@/app-layer/schemas/audit-inventory.schemas';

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

type Choices = Partial<Pick<MakeInventoryRunInput, 'groups' | 'selling' | 'purchases' | 'smallest'>>;
const make = (datasetId: string, choices: Choices): Promise<RunView> =>
    makeInventoryRun(ctxOf(), MakeInventoryRunSchema.parse({ auditId: at[A]!.audit, procedure: 'VALUATION', datasetId, groups: null, selling: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID(), ...choices }));

const fromPrices = (datasetId: string, more: object = {}) => ({ from: 'PRICE_LIST' as const, datasetId, sellingCost: '0', completionCost: '0', vatRate: null, discount: '0', later: { days: 90, used: true }, ...more });
const fromSales = (datasetId: string, more: object = {}) => ({ from: 'SALES' as const, datasetId, sellingCost: '0', completionCost: '0', vatRate: null, firstDay: '2026-01-01', lastDay: '2026-01-31', smallestShare: '1', ...more });
const lastBought = (datasetId: string, vatRate: string | null = null) => ({ datasetId, includesVat: vatRate !== null, vatRate });

async function every(runId: string, outcome: ValuationOutcome): Promise<ResultRow[]> {
    const rows: ResultRow[] = [];
    for (let after: string | undefined = undefined; ; ) {
        const page: Awaited<ReturnType<typeof listInventoryResults>> = await listInventoryResults(ctxOf(), runId, { outcome, after });
        rows.push(...page.rows);
        if (page.nextAfter === null) return rows;
        after = page.nextAfter;
    }
}
/** Each listed item under its outcomes. */
async function listed(run: RunView): Promise<Record<string, Partial<Record<ValuationOutcome, ResultRow>>>> {
    const found: Record<string, Partial<Record<ValuationOutcome, ResultRow>>> = {};
    for (const outcome of VALUATION_OUTCOMES) for (const row of await every(run.id, outcome)) (found[row.code] ??= {})[outcome] = row;
    return found;
}

const V1 = { itemCode: 'V1', quantity: '100', amount: '1200' };
const sold = { from: '2026-01-01', day: '2026-01-31' };

describe('the worked examples', () => {
    it('V1 to V3: a price with VAT, one with room to spare, and none', async () => {
        const list = await dataset('STOCK_LIST', [V1, { itemCode: 'V2', quantity: '50', amount: '400' }, { itemCode: 'V3', quantity: '3', amount: '900' }]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'V1', unitPrice: '13.2' }, { itemCode: 'V2', unitPrice: '18' }], { vatIncluded: true });
        const run = await make(list, { selling: fromPrices(prices, { sellingCost: '5', vatRate: '20' }) });
        const rows = await listed(run);

        // 13.20 less 20% VAT is 11.00, less 5% is 10.45.
        expect(rows.V1!.ABOVE_SELLING_PRICE).toMatchObject({ rank: 1, quantity: '100', value: '1200', valueEach: '12', priceInFile: '13.2', netPrice: '11', realisable: '1045', realisableEach: '10.45', excess: '155', left: '155' });
        // 712.50 against 400: 312.50 of room, and it takes nothing off V1.
        expect(rows.V2).toBeUndefined();
        expect(rows.V3).toEqual({ NOT_TESTED: expect.objectContaining({ value: '900', sellingWhyNot: 'NOT_IN_PRICES', about: null, canDecide: false }) });
        expect(run.figures).toMatchObject({
            all: { items: 3, value: '2500' },
            selling: { found: 2, tested: { items: 2, value: '1600' }, above: { items: 1, amount: '155' }, small: { items: 0, amount: '0' }, notTested: [{ why: 'NOT_IN_PRICES', items: 1, value: '900', unknown: 0 }], soldValue: null },
            listed: { ABOVE_SELLING_PRICE: 1, NOT_TESTED: 1 },
        });
    });

    it('V1 with the VAT left in finds nothing, which is why the rate is asked for', async () => {
        const list = await dataset('STOCK_LIST', [V1]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'V1', unitPrice: '13.2' }], { vatIncluded: false });
        const run = await make(list, { selling: fromPrices(prices, { sellingCost: '5' }) });
        expect(run.figures.selling).toMatchObject({ tested: { items: 1 }, above: { items: 0 } });
        const included = await dataset('PRICE_LIST', [{ itemCode: 'V1', unitPrice: '13.2' }], { vatIncluded: true });
        expect(await refusal(make(list, { selling: fromPrices(included, { sellingCost: '5' }) }))).toEqual([400, 'VAT_RATE_NEEDED']);
    });

    it('V4: stock in lev against prices in euro, and the other way round', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V4', quantity: '100', amount: '2400' }], { currency: 'BGN' });
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'V4', unitPrice: '11.5' }], { currency: 'EUR', vatIncluded: false });
        const run = await make(list, { selling: fromPrices(prices) });
        // 1,150 EUR × 1.95583 = 2,249.2045 BGN.
        expect((await listed(run)).V4!.ABOVE_SELLING_PRICE).toMatchObject({ realisable: '2249.2045', excess: '150.7955', netPrice: '22.492045' });
        expect(run).toMatchObject({ warnings: ['LEV_AND_EURO_COMPARED'], list: { currency: 'BGN' } });
        // 150.7955 BGN is 77.10 EUR.
        const inEuro = await dataset('STOCK_LIST', [{ itemCode: 'V4', quantity: '100', amount: '1227.1' }], { currency: 'EUR' });
        const inLev = await dataset('PRICE_LIST', [{ itemCode: 'V4', unitPrice: '22.492045' }], { currency: 'BGN', vatIncluded: false });
        expect((await listed(await make(inEuro, { selling: fromPrices(inLev) }))).V4!.ABOVE_SELLING_PRICE).toMatchObject({ realisable: '1150', excess: '77.1' });
        const inDollar = await dataset('PRICE_LIST', [{ itemCode: 'V4', unitPrice: '11.5' }], { currency: 'USD', vatIncluded: false });
        expect(await refusal(make(list, { selling: fromPrices(inDollar) }))).toEqual([409, 'CURRENCIES_DIFFER']);
    });

    it('V5: the last purchase cost, without VAT and with it', async () => {
        const list = await dataset('STOCK_LIST', [V1]);
        const net = await dataset('PURCHASE_COSTS', [{ itemCode: 'V1', onDate: '2025-12-10', unitCost: '11.4' }], { from: '2025-01-01' });
        expect((await listed(await make(list, { purchases: lastBought(net) }))).V1!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '11.4', purchaseOn: '2025-12-10', purchaseExcess: '60' });
        const gross = await dataset('PURCHASE_COSTS', [{ itemCode: 'V1', onDate: '2025-12-10', unitCost: '13.68' }], { from: '2025-01-01', headers: { unitCost: 'Ед. цена с ДДС' } });
        expect((await listed(await make(list, { purchases: lastBought(gross, '20') }))).V1!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '11.4', purchaseExcess: '60' });
        // The same cost taken as one without VAT hides it, and the header says so.
        const wrong = await make(list, { purchases: lastBought(gross) });
        expect(wrong).toMatchObject({ warnings: ['COST_HEADER_SAYS_VAT'], figures: { purchases: { above: { items: 0 } } } });
    });

    it('V6 and V7: what goods were sold for, with returns left out and a credit note on the price alone counted', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V6', quantity: '100', amount: '1300' }, { itemCode: 'V6N', quantity: '100', amount: '1300' }, { itemCode: 'V7', quantity: '1', amount: '40' }]);
        const sales = await dataset('SALES_LINES', [
            { itemCode: 'V6', onDate: '2026-01-05', quantity: '450', amount: '5400' },
            { itemCode: 'V6', onDate: '2026-01-09', quantity: '-10', amount: '-120' },
            { itemCode: 'V6N', onDate: '2026-01-05', quantity: '450', amount: '5400' },
            { itemCode: 'V6N', onDate: '2026-01-09', quantity: '-10', amount: '-120' },
            { itemCode: 'V6N', onDate: '2026-01-10', quantity: '0', amount: '-60' },
            { itemCode: 'V7', onDate: '2026-01-05', quantity: '10', amount: '120' },
            { itemCode: 'V7', onDate: '2026-01-12', quantity: '-9', amount: '-45' },
        ], { ...sold, vatIncluded: false });
        const rows = await listed(await make(list, { selling: fromSales(sales) }));
        expect(rows.V6!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '12', realisable: '1200', quantitySold: '450', quantityReturned: '10', signs: expect.arrayContaining(['RETURNS_LEFT_OUT']) });
        expect(rows.V6N!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '11.866667', realisable: '1186.666667', excess: '113.333333' });
        // 12.00, never (120 − 45) ÷ (10 − 9) = 75.00.
        expect(rows.V7!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '12', excess: '28' });
    });

    it('V8 to V11: what is only rounding is no finding', async () => {
        const list = await dataset('STOCK_LIST', [
            { itemCode: 'V8', quantity: '3', amount: '10' },
            { itemCode: 'V9', quantity: '7000', amount: '3000' },
            { itemCode: 'V10', quantity: '3', amount: '100' },
            { itemCode: 'V11', quantity: '10000', amount: '3333' },
        ]);
        const costs = await dataset('PURCHASE_COSTS', [
            { itemCode: 'V8', onDate: '2025-12-01', quantity: '3', amount: '10' },
            { itemCode: 'V9', onDate: '2025-12-01', quantity: '7000', amount: '3000' },
            { itemCode: 'V10', onDate: '2025-12-01', unitCost: '33.33' },
            { itemCode: 'V11', onDate: '2025-12-01', unitCost: '0.33' },
        ], { from: '2025-01-01' });
        // With no smallest difference of the auditor's own, so that only the rounding is left to say it.
        const run = await make(list, { purchases: lastBought(costs), smallest: { amount: '0', percent: '0' } });
        expect(await listed(run)).toEqual({});
        // V8 and V9 are what was paid for as many; V10 is 0.01 under 0.015 and V11 33.00 under 50.00.
        expect(run.figures.purchases).toMatchObject({ tested: { items: 4 }, above: { items: 0, amount: '0' }, small: { items: 2, amount: '33.01' }, decimals: 2 });
    });

    it('V12: goods given for nothing are no cost', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V12', quantity: '12', amount: '120' }, { itemCode: 'V12Z', quantity: '1', amount: '5' }]);
        const costs = await dataset('PURCHASE_COSTS', [
            { itemCode: 'V12', onDate: '2025-12-20', quantity: '10', unitCost: '5' },
            { itemCode: 'V12', onDate: '2025-12-20', quantity: '2', unitCost: '0' },
            { itemCode: 'V12Z', onDate: '2025-12-20', quantity: '1', unitCost: '0' },
        ], { from: '2025-01-01' });
        const rows = await listed(await make(list, { purchases: lastBought(costs) }));
        expect(rows.V12!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '5', purchaseExcess: '60', signs: expect.arrayContaining(['FREE_GOODS']) });
        expect(rows.V12Z!.NOT_TESTED).toMatchObject({ purchaseWhyNot: 'COST_IS_ZERO' });
    });

    it('V13: a lower price soon after the day', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V13', quantity: '10', amount: '150' }]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'V13', unitPrice: '20', validFrom: '2025-06-01' }, { itemCode: 'V13', unitPrice: '9', validFrom: '2026-01-10' }], { vatIncluded: false });
        const used = await make(list, { selling: fromPrices(prices) });
        expect((await listed(used)).V13!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '20', priceOn: '2025-06-01', laterPrice: '9', laterPriceOn: '2026-01-10', realisable: '90', excess: '60', signs: expect.arrayContaining(['LOWER_PRICE_LATER']) });
        const notUsed = await make(list, { selling: fromPrices(prices, { later: { days: 90, used: false } }) });
        expect(notUsed.figures.selling).toMatchObject({ above: { items: 0 }, signs: { LOWER_PRICE_LATER: 1 } });
        // Nine days after it, the look ahead is not there yet.
        expect((await make(list, { selling: fromPrices(prices, { later: { days: 9, used: true } }) })).figures.selling).toMatchObject({ above: { items: 0 }, signs: { LOWER_PRICE_LATER: 0 } });
        expect((await make(list, { selling: fromPrices(prices, { later: { days: 10, used: true } }) })).figures.selling).toMatchObject({ above: { items: 1, amount: '60' } });
    });

    it('V14: a line of the list that does not multiply, tested with nothing beside the list', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V14', quantity: '100', unitCost: '12', amount: '1900' }, { itemCode: 'OK', quantity: '3', unitCost: '3.33', amount: '10' }]);
        const run = await make(list, {});
        expect((await listed(run)).V14).toEqual({ DOES_NOT_MULTIPLY: expect.objectContaining({ multiplied: '700', about: '700' }) });
        expect(run.figures).toMatchObject({ selling: null, purchases: null, arithmetic: { lines: 2, tooHigh: { items: 1, amount: '700' }, tooLow: { items: 0, amount: '0' }, small: { items: 1, amount: '0.01' } } });
    });

    it('V15: no selling price does not hide what the last purchase shows', async () => {
        const list = await dataset('STOCK_LIST', [V1, { itemCode: 'OTHER', quantity: '1', amount: '1' }]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'OTHER', unitPrice: '5' }], { vatIncluded: false });
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'V1', onDate: '2025-12-10', unitCost: '11.4' }], { from: '2025-01-01' });
        const rows = await listed(await make(list, { selling: fromPrices(prices), purchases: lastBought(costs) }));
        expect(rows.V1!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseExcess: '60', sellingWhyNot: 'NOT_IN_PRICES' });
        // "Tested" means against a selling price, so it is among those not tested as well.
        expect(rows.V1!.NOT_TESTED).toMatchObject({ sellingWhyNot: 'NOT_IN_PRICES', purchaseWhyNot: null });
    });

    it('V16: one piece sold says nothing about ten thousand, unless it was sold for less', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'V16', quantity: '10000', amount: '500000' }, { itemCode: 'V16L', quantity: '10000', amount: '500000' }]);
        const sales = await dataset('SALES_LINES', [{ itemCode: 'V16', onDate: '2026-01-05', quantity: '1', amount: '80' }, { itemCode: 'V16L', onDate: '2026-01-05', quantity: '1', amount: '30' }], { ...sold, vatIncluded: false });
        const run = await make(list, { selling: fromSales(sales) });
        const rows = await listed(run);
        expect(rows.V16).toEqual({ NOT_TESTED: expect.objectContaining({ sellingWhyNot: 'SOLD_TOO_FEW' }) });
        expect(rows.V16L).toEqual({ ABOVE_SELLING_PRICE: expect.objectContaining({ excess: '200000', sellingWhyNot: null, signs: expect.arrayContaining(['FEW_SOLD']) }) });
        // Tested is 500,000 of a million, and of that only one piece was really sold.
        expect(run.figures.selling).toMatchObject({ tested: { items: 1, value: '500000' }, soldValue: '50' });
        // One percent of it is enough to be tested, and one piece less is not.
        const share = await dataset('SALES_LINES', [{ itemCode: 'V16', onDate: '2026-01-05', quantity: '100', amount: '8000' }, { itemCode: 'V16L', onDate: '2026-01-05', quantity: '99', amount: '7920' }], { ...sold, vatIncluded: false });
        expect(await listed(await make(list, { selling: fromSales(share) }))).toEqual({ V16L: { NOT_TESTED: expect.objectContaining({ sellingWhyNot: 'SOLD_TOO_FEW' }) } });
    });
});

describe('what a file says and what was really sold', () => {
    /** With a unit in every file, so that no sign is about that. */
    const inUnits = <T extends object>(lines: readonly T[]) => lines.map((line) => ({ unit: 'бр', ...line }));
    it('a price without a first day is of the price list\'s own day', async () => {
        const list = await dataset('STOCK_LIST', inUnits([{ itemCode: 'P1', quantity: '10', amount: '150' }]));
        const older = { itemCode: 'P1', unitPrice: '20', validFrom: '2025-06-01' };
        const undated = { itemCode: 'P1', unitPrice: '12', validFrom: null };
        const priceList = (lines: object[], day: string) => dataset('PRICE_LIST', inUnits(lines), { day, vatIncluded: false });
        const against = async (prices: string, later: object) => {
            const run = await make(list, { selling: fromPrices(prices, { later }) });
            return { row: (await listed(run)).P1!, run };
        };
        const over = async (lines: object[], day: string, later: object) => against(await priceList(lines, day), later);
        // Newer than the dated one, and of the stock list's day.
        expect((await over([older, undated], '2025-12-31', { days: 90, used: false })).row.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '12', priceOn: '2025-12-31', laterPrice: null, excess: '30' });
        // A price list of March says nothing about December's price, but it is a lower price soon after.
        const march = await over([older, undated], '2026-03-01', { days: 90, used: true });
        expect(march.row.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '20', priceOn: '2025-06-01', laterPrice: '12', laterPriceOn: '2026-03-01', excess: '30', signs: ['LOWER_PRICE_LATER'] });
        // With no earlier price it is the only one there is.
        const only = await over([undated, { ...undated, validFrom: '2026-01-20', unitPrice: '11' }], '2026-03-01', { days: 90, used: true });
        expect(only.row.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: null, priceOn: null, priceInFile: null, laterPrice: '11', laterPriceOn: '2026-01-20', realisable: '110', excess: '40', signs: ['ONLY_LATER_PRICE'] });
        expect(only.run.figures.selling!.signs).toMatchObject({ ONLY_LATER_PRICE: 1, LOWER_PRICE_LATER: 0 });
        expect(only.run.sources[0]).toMatchObject({ day: '2026-03-01' });
        const alone = await priceList([undated], '2026-03-01');
        for (const later of [{ days: 90, used: false }, { days: 59, used: true }]) expect((await against(alone, later)).row).toEqual({ NOT_TESTED: expect.objectContaining({ sellingWhyNot: 'FIRST_PRICE_IS_LATER' }) });
        expect((await against(alone, { days: 60, used: true })).row.ABOVE_SELLING_PRICE).toMatchObject({ laterPrice: '12', excess: '30' });
    });

    it('what came back was not sold, and a sale that was cancelled gives no price', async () => {
        const stock = (itemCode: string) => ({ itemCode, quantity: '100', amount: '1000' });
        const list = await dataset('STOCK_LIST', inUnits(['BACK', 'PART', 'GONE', 'MORE', 'TWICE'].map(stock)));
        const line = (itemCode: string, quantity: string, amount: string, day = '2026-01-05') => ({ itemCode, onDate: day, quantity, amount });
        const sales = await dataset('SALES_LINES', inUnits([
            // Sold for 90 a piece by mistake and cancelled; the real sale is at 9.
            line('BACK', '10', '900'), line('BACK', '-10', '-900', '2026-01-06'), line('BACK', '50', '450', '2026-01-07'),
            // Fifty sold and thirty of them returned: twenty were really sold.
            line('PART', '50', '450'), line('PART', '-30', '-270', '2026-01-09'),
            line('GONE', '40', '4000'), line('GONE', '-40', '-4000', '2026-01-09'),
            // More came back than was sold in these days, at another price.
            line('MORE', '5', '45'), line('MORE', '-8', '-80', '2026-01-09'),
            // Two sales alike, and one of them cancelled.
            line('TWICE', '2', '18'), line('TWICE', '2', '18'), line('TWICE', '-2', '-18', '2026-01-09'),
        ]), { ...sold, vatIncluded: false });
        const run = await make(list, { selling: fromSales(sales) });
        const rows = await listed(run);
        expect(rows.BACK!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '9', excess: '100', quantitySold: '50', quantityReturned: null, quantityCancelled: '10', priceLow: '9', priceHigh: '9', signs: ['SALES_CANCELLED'] });
        expect(rows.PART!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '9', quantitySold: '50', quantityReturned: '30', quantityCancelled: null, signs: ['RETURNS_LEFT_OUT'] });
        expect(rows.GONE).toEqual({ NOT_TESTED: expect.objectContaining({ sellingWhyNot: 'ALL_RETURNED', netPrice: null, quantitySold: '0', quantityCancelled: '40' }) });
        expect(rows.MORE).toEqual({ NOT_TESTED: expect.objectContaining({ sellingWhyNot: 'ALL_RETURNED', quantitySold: '5', quantityReturned: '8' }) });
        expect(rows.TWICE!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '9', quantitySold: '2', quantityCancelled: '2' });
        // Of what was tested: 50, 20 and 2 of a hundred pieces at 10.00.
        expect(run.figures.selling).toMatchObject({ tested: { items: 3 }, soldValue: '720', signs: { SALES_CANCELLED: 2, RETURNS_LEFT_OUT: 1 } });
    });

    it('a note on the price alone is said for itself', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'N1', quantity: '100', amount: '1300' }]);
        const sales = await dataset('SALES_LINES', [{ itemCode: 'N1', onDate: '2026-01-05', quantity: '100', amount: '1200' }, { itemCode: 'N1', onDate: '2026-01-10', quantity: '0', amount: '-60' }], { ...sold, vatIncluded: false });
        expect((await listed(await make(list, { selling: fromSales(sales) }))).N1!.ABOVE_SELLING_PRICE).toMatchObject({ netPrice: '11.4', priceInFile: '1140', priceCorrections: '-60', excess: '160' });
    });

    it('the last purchase is what was paid, and the unit cost only where that is not told', async () => {
        const list = await dataset('STOCK_LIST', ['LESS', 'MISSING', 'ZERO', 'EVEN'].map((itemCode) => ({ itemCode, quantity: '10', amount: '100' })));
        const costs = await dataset('PURCHASE_COSTS', [
            // 10.00 a piece on the invoice, less a discount: 80 for ten.
            { itemCode: 'LESS', onDate: '2025-12-10', quantity: '10', unitCost: '10', amount: '80' },
            { itemCode: 'MISSING', onDate: '2025-12-10', unitCost: '9' },
            // A unit cost of 0 beside an amount is a column nobody filled in.
            { itemCode: 'ZERO', onDate: '2025-12-10', quantity: '10', unitCost: '0', amount: '90' },
            // Half a cent on what three cost is 0.016667 for ten, and this is 0.033333 off. Half a cent on each of ten would hide it.
            { itemCode: 'EVEN', onDate: '2025-12-10', quantity: '3', unitCost: '10', amount: '29.99' },
        ], { from: '2025-01-01' });
        const run = await make(list, { purchases: lastBought(costs), smallest: { amount: '0', percent: '0' } });
        const rows = await listed(run);
        expect(rows.LESS!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '8', costInFile: '80', costPieces: '10', purchaseExcess: '20' });
        expect(rows.MISSING!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '9', costInFile: '9', costPieces: '1', purchaseExcess: '10' });
        expect(rows.ZERO!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseCost: '9', costInFile: '90', purchaseExcess: '10' });
        expect(rows.EVEN!.ABOVE_LAST_PURCHASE).toMatchObject({ purchaseExcess: '0.033333' });
        expect(run.figures.purchases).toMatchObject({ decimals: 2, amountDecimals: 2 });
    });

    it('goods below zero take nothing off what was tested', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'GOOD', quantity: '10', amount: '1000' }, { itemCode: 'BELOW', quantity: '-5', amount: '-500' }, { itemCode: 'BLANK', quantity: '2', amount: null }, { itemCode: 'PARTLY', quantity: '1', amount: '20' }, { itemCode: 'PARTLY', quantity: '1', amount: null }]);
        const prices = await dataset('PRICE_LIST', ['GOOD', 'BELOW', 'BLANK', 'PARTLY'].map((itemCode) => ({ itemCode, unitPrice: '500' })), { vatIncluded: false });
        const { figures } = await make(list, { selling: fromPrices(prices) });
        expect(figures).toMatchObject({ all: { items: 4, value: '520' }, aboveZero: { items: 2, value: '1020' }, belowZero: { items: 1, value: '-500' }, unknown: 2, selling: { tested: { items: 1, value: '1000', aboveZero: '1000' } } });
        expect(percentOf(figures.selling!.tested.aboveZero, figures.aboveZero.value)).toBe(98);
        expect(figures.selling!.notTested.find(({ why }) => why === 'COST_INCOMPLETE')).toEqual({ why: 'COST_INCOMPLETE', items: 2, value: '20', unknown: 2 });
    });

    it('an item with a sign and without a difference can be found', async () => {
        const list = await dataset('STOCK_LIST', inUnits([{ itemCode: 'M1', quantity: '10', amount: '50' }, { itemCode: 'M2', quantity: '10', amount: '200' }, { itemCode: 'M3', quantity: '10', amount: '50' }]));
        const prices = await dataset('PRICE_LIST', inUnits(['M1', 'M2'].flatMap((itemCode) => [{ itemCode, unitPrice: '20', validFrom: '2025-06-01' }, { itemCode, unitPrice: '10', validFrom: '2026-01-10' }]).concat({ itemCode: 'M3', unitPrice: '20', validFrom: '2025-06-01' })), { vatIncluded: false });
        const run = await make(list, { selling: fromPrices(prices) });
        const rows = await listed(run);
        expect(rows).toEqual({ M1: { MARKED: expect.objectContaining({ signs: ['LOWER_PRICE_LATER'], excess: null, about: null, canDecide: false, realisable: '100' }) }, M2: { ABOVE_SELLING_PRICE: expect.objectContaining({ signs: ['LOWER_PRICE_LATER'] }) } });
        expect(run.figures).toMatchObject({ selling: { signs: { LOWER_PRICE_LATER: 2 } }, listed: { MARKED: 1 } });
    });

    it('rows of one item are added together, and what that hides is said', async () => {
        const list = await dataset('STOCK_LIST', [
            { itemCode: 'HIDE', quantity: '100', unitCost: '10', amount: '1700' }, { itemCode: 'HIDE', quantity: '100', unitCost: '10', amount: '300' },
            { itemCode: 'ONE', quantity: '3', unitCost: '4', amount: '20' },
        ]);
        const run = await make(list, {});
        const rows = await listed(run);
        expect(rows.HIDE).toEqual({ MARKED: expect.objectContaining({ signs: ['ROWS_EVEN_OUT'], multiplied: '0', rowsCompared: 2, rowsUnitCost: null, rowsMultiplied: '2000', rowsAmount: '2000', rowsApart: '1400' }) });
        expect(rows.ONE).toEqual({ DOES_NOT_MULTIPLY: expect.objectContaining({ multiplied: '8', rowsCompared: 1, rowsQuantity: '3', rowsUnitCost: '4', rowsMultiplied: '12', rowsAmount: '20' }) });
        expect(run.figures.arithmetic).toMatchObject({ lines: 3, evenOut: { items: 1, amount: '1400' }, tooHigh: { items: 1, amount: '8' } });
    });

    it('with both comparisons, what was not compared with a purchase is named too', async () => {
        const list = await dataset('STOCK_LIST', [V1, { itemCode: 'NEVER', quantity: '1', amount: '9', unit: 'бр' }]);
        const prices = await dataset('PRICE_LIST', ['V1', 'NEVER'].map((itemCode) => ({ itemCode, unitPrice: '50', unit: null })), { vatIncluded: false });
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'V1', onDate: '2025-12-10', unitCost: '11.4', unit: 'бр' }], { from: '2025-01-01' });
        const run = await make(list, { selling: fromPrices(prices), purchases: lastBought(costs) });
        expect(await listed(run)).toEqual({ V1: { ABOVE_LAST_PURCHASE: expect.objectContaining({ signs: ['UNIT_NOT_IN_LIST'] }) }, NEVER: { NOT_COMPARED_WITH_PURCHASE: expect.objectContaining({ purchaseWhyNot: 'NOT_IN_PURCHASES', sellingWhyNot: null }) } });
        // Each file that names no unit is said for itself.
        expect(run.figures).toMatchObject({ selling: { signs: { UNIT_NOT_IN_LIST: 1, UNIT_NOT_IN_PRICES: 2 } }, purchases: { signs: { UNIT_NOT_IN_LIST: 1, UNIT_NOT_IN_PURCHASES: 0 } }, listed: { NOT_TESTED: 0, NOT_COMPARED_WITH_PURCHASE: 1 } });
    });
});

/** Repeats itself for a seed. */
function lots(seed: number) {
    let state = seed;
    const next = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
    const whole = (below: number) => Math.floor(next() * below);
    return { whole, one: <T>(of: readonly T[]): T => of[whole(of.length)]!, maybe: (chance: number) => next() < chance };
}

/** Worked out again from what the files say, step by step, it is the same to the last digit. */
function expectWorkedOutAgain({ parameters: { selling, purchases }, list, sources }: RunView, row: ResultRow): void {
    const fileOf = (purchase: boolean) => sources.find(({ role }) => (role === 'PURCHASES') === purchase)!.currency!;
    if (selling && row.realisable !== null) {
        const steps = sellingSteps(row, selling, { file: fileOf(false), list: list.currency! })!;
        expect(steps.at(-2)!.result).toBe(row.realisable);
        if (row.excess !== null) expect(steps.at(-1)!.result).toBe(row.excess);
    } else if (selling) expect(sellingSteps(row, selling, { file: fileOf(false), list: list.currency! })).toBeNull();
    if (purchases && row.purchaseExcess !== null) expect(purchaseSteps(row, purchases.vatRate, { file: fileOf(true), list: list.currency! })!.at(-1)!.result).toBe(row.purchaseExcess);
}

/** What the run lists and adds up, held against the plain one. */
async function expectSame(run: RunView, plain: PlainRun): Promise<void> {
    const items = valuePlainly(plain);
    const by: Record<ValuationOutcome, (item: (typeof items)[number]) => string | null> = {
        MARKED: (item) => item.value,
        NOT_COMPARED_WITH_PURCHASE: (item) => item.value,
        ABOVE_SELLING_PRICE: (item) => item.excess,
        ABOVE_LAST_PURCHASE: (item) => item.purchaseExcess,
        DOES_NOT_MULTIPLY: (item) => item.multiplied && item.multiplied.replace('-', ''),
        NOT_TESTED: (item) => item.value,
    };
    for (const outcome of VALUATION_OUTCOMES) {
        const rows = await every(run.id, outcome);
        for (const row of rows) expectWorkedOutAgain(run, row);
        const size = (item: (typeof items)[number]) => (by[outcome](item) === null ? null : toMillionths(by[outcome](item)!));
        const expected = items
            .filter(({ outcomes }) => outcomes.includes(outcome))
            .map((item) => ({ ...item, signs: signsFor(outcome, item.signs as ValuationSign[]) }))
            .sort((a, b) => (size(a) === size(b) ? (a.code < b.code ? -1 : 1) : size(a) === null ? 1 : size(b) === null ? -1 : size(a)! > size(b)! ? -1 : 1));
        expect(rows.map(({ rank }) => rank)).toEqual(rows.map((_, i) => i + 1));
        const said = expected.map(({ outcomes: _, nothing: __, unknown: ___, signs, ...rest }) => ({ ...rest, signs: [...signs].sort() }));
        // Every column the plain one has, and no other.
        expect(rows.map((row) => Object.fromEntries(Object.keys(said[0] ?? {}).map((column) => [column, column === 'signs' ? [...row.signs].sort() : row[column as keyof ResultRow]])))).toEqual(said);
        expect(rows).toHaveLength(said.length);
    }
    const total = (amounts: ReadonlyArray<string | null>) => fromMillionths(amounts.reduce((sum, amount) => sum + toMillionths(amount ?? '0'), BigInt(0)));
    const { figures } = run;
    const worth = (those: typeof items) => ({ items: those.length, value: total(those.map(({ value }) => value)) });
    const positive = (those: typeof items) => those.filter(({ value }) => value !== null && toMillionths(value) > BigInt(0));
    expect(figures.all).toEqual(worth(items));
    expect(figures.aboveZero).toEqual(worth(positive(items)));
    expect(figures.belowZero).toEqual(worth(items.filter(({ value }) => value !== null && toMillionths(value) < BigInt(0))));
    expect(figures.unknown).toBe(items.filter(({ unknown }) => unknown).length);
    expect(figures.marked).toBe(items.filter(({ outcomes }) => outcomes.includes('MARKED')).length);
    const signed = <S extends ValuationSign>(those: typeof items, signs: readonly S[]) => Object.fromEntries(signs.map((sign) => [sign, those.filter((item) => item.signs.includes(sign)).length]));
    expect(figures.nothingInStock).toBe(items.filter(({ nothing }) => nothing).length);
    const reasons = (of: (item: (typeof items)[number]) => string | null) => Object.fromEntries([...Map.groupBy(items.filter((item) => of(item) !== null), (item) => of(item)!)].map(([why, those]) => [why, { ...worth(those), unknown: those.filter(({ unknown }) => unknown).length }]));
    const said = (notTested: ReadonlyArray<{ why: string; items: number; value: string }>) => Object.fromEntries(notTested.map(({ why, ...rest }) => [why, rest]));
    if (figures.selling) {
        const tested = items.filter(({ nothing, sellingWhyNot }) => !nothing && sellingWhyNot === null);
        expect(figures.selling.tested).toEqual({ ...worth(tested), aboveZero: worth(positive(tested)).value });
        expect(said(figures.selling.notTested)).toEqual(reasons(({ sellingWhyNot }) => sellingWhyNot));
        expect(figures.selling.above).toEqual({ items: tested.filter(({ excess }) => excess).length, amount: total(tested.map(({ excess }) => excess)) });
        const small = tested.map(({ value, realisable, excess }) => (excess === null ? toMillionths(value!) - toMillionths(realisable!) : BigInt(0))).filter((left) => left > BigInt(0));
        expect(figures.selling.small).toEqual({ items: small.length, amount: fromMillionths(small.reduce((a, b) => a + b, BigInt(0))) });
        expect(figures.selling.signs).toEqual(signed(tested, ['LOWER_PRICE_LATER', 'ONLY_LATER_PRICE', 'FEW_SOLD', 'RETURNS_LEFT_OUT', 'SALES_CANCELLED', 'UNIT_NOT_IN_LIST', 'UNIT_NOT_IN_PRICES']));
    }
    if (figures.purchases) {
        const compared = items.filter(({ nothing, purchaseWhyNot }) => !nothing && purchaseWhyNot === null);
        expect(figures.purchases.tested).toEqual({ ...worth(compared), aboveZero: worth(positive(compared)).value });
        expect(figures.purchases.signs).toEqual(signed(compared, ['FREE_GOODS', 'UNIT_NOT_IN_LIST', 'UNIT_NOT_IN_PURCHASES']));
        expect(said(figures.purchases.notTested)).toEqual(reasons(({ purchaseWhyNot }) => purchaseWhyNot));
        expect(figures.purchases.above).toEqual({ items: items.filter(({ purchaseExcess }) => purchaseExcess).length, amount: total(items.map(({ purchaseExcess }) => purchaseExcess)) });
    }
    if (figures.arithmetic) {
        const even = items.filter(({ signs }) => signs.includes('ROWS_EVEN_OUT'));
        expect(figures.arithmetic.evenOut).toEqual({ items: even.length, amount: total(even.map(({ rowsApart }) => rowsApart)) });
    }
}

describe('against a plain walk over the lines', () => {
    const UNITS = ['бр', 'Бр.', 'кг', null] as const;
    const GROUPS = ['Гуми', 'Tyres', null] as const;

    it.each(Array.from({ length: 24 }, (_, i) => i + 1))('random data %i', async (seed) => {
        const { whole, one, maybe } = lots(seed * 7_919);
        const decimals = one([0, 2, 4, 6]);
        const amount = (most: number) => fromMillionths((BigInt(whole(most * 1000)) * BigInt(1_000_000)) / BigInt(one([1000, 700, 300, 1])) / BigInt(10) ** BigInt(6 - decimals) * BigInt(10) ** BigInt(6 - decimals));
        const day = (year: number) => `${year}-${String(1 + whole(12)).padStart(2, '0')}-${String(1 + whole(28)).padStart(2, '0')}`;
        const codes = Array.from({ length: 60 }, (_, i) => `${one(['A', 'Б', 'z'])}-${i}`);
        const oneUnit = maybe(0.5);
        const unit = () => (oneUnit ? 'бр' : one(UNITS));
        const [unitCosts, amounts] = [maybe(0.8), maybe(0.8)];
        const list: Plain[] = codes.flatMap((itemCode) =>
            Array.from({ length: 1 + whole(3) }, () => {
                const quantity = maybe(0.1) ? '0' : `${maybe(0.05) ? '-' : ''}${amount(500)}`.replace(/^-0$/, '0');
                return { itemCode, quantity, unit: unit(), productGroup: one(GROUPS), unitCost: unitCosts || !amounts ? (maybe(0.05) ? null : amount(50)) : null, amount: amounts ? (maybe(0.05) ? null : amount(5_000)) : null };
            }),
        );
        const chosen = <T,>(lines: T[]) => lines.filter(() => maybe(0.9));
        const currency = () => one(['EUR', 'BGN'] as const);
        const listCurrency = currency();
        const id = await dataset('STOCK_LIST', list, { currency: listCurrency });
        const vat = (included: boolean) => (included ? one(['20', '9', '0', '7.25']) : null);
        const percent = () => one(['0', '5', '12.5', '33.33']);

        let selling: PlainRun['selling'] = null;
        let sellingId = '';
        const included = maybe(0.5);
        const shared = { sellingCost: percent(), completionCost: percent(), vatRate: vat(included), currency: currency() };
        if (maybe(0.5)) {
            const lines = chosen(codes.flatMap((itemCode) => Array.from({ length: 1 + whole(4) }, (): Plain => ({ itemCode, unit: unit(), unitPrice: maybe(0.05) ? '0' : maybe(0.3) ? '7.5' : amount(60), validFrom: maybe(0.2) ? null : maybe(0.3) ? '2025-12-01' : day(one([2024, 2025, 2026])) }))));
            const listed = one(['2025-12-20', '2025-12-31', '2026-01-15', '2026-12-31']);
            selling = { from: 'PRICE_LIST', lines, day: listed, ...shared, discount: percent(), later: { days: one([30, 90, 366]), used: maybe(0.5) } };
            sellingId = await dataset('PRICE_LIST', lines, { currency: shared.currency, vatIncluded: included, day: listed });
        } else if (maybe(0.8)) {
            const lines = chosen(codes.flatMap((itemCode) => Array.from({ length: 1 + whole(5) }, (): Plain => {
                const quantity = maybe(0.1) ? '0' : `${maybe(0.2) ? '-' : ''}${amount(40)}`.replace(/^-0$/, '0');
                return maybe(0.5) ? { itemCode, unit: unit(), onDate: day(2025), quantity, unitPrice: amount(60), amount: null } : { itemCode, unit: unit(), onDate: day(2025), quantity, unitPrice: null, amount: `${quantity.startsWith('-') || maybe(0.05) ? '-' : ''}${amount(900)}`.replace(/^-0$/, '0') };
            })));
            // Some of them came back in full, one of those twice.
            const minus = (text: string | null | undefined) => (text ? (text.startsWith('-') ? text.slice(1) : `-${text}`.replace(/^-0$/, '0')) : text);
            lines.push(...lines.filter(({ quantity }) => quantity !== '0' && maybe(0.25)).flatMap((line) => Array.from({ length: maybe(0.2) ? 2 : 1 }, () => ({ ...line, onDate: day(2025), quantity: minus(line.quantity), amount: minus(line.amount) }))));
            selling = { from: 'SALES', lines, ...shared, firstDay: '2025-03-01', lastDay: '2025-11-15', smallestShare: one(['0', '1', '20']) };
            sellingId = await dataset('SALES_LINES', lines, { currency: shared.currency, vatIncluded: included, from: '2025-01-01', day: '2025-12-31' });
        }
        let purchases: PlainRun['purchases'] = null;
        let purchasesId = '';
        if (selling === null || maybe(0.7)) {
            const lines = chosen(codes.flatMap((itemCode) => Array.from({ length: 1 + whole(4) }, (): Plain => {
                const at2 = { itemCode, unit: unit(), onDate: maybe(0.3) ? '2025-12-20' : day(one([2025, 2026])) };
                return maybe(0.6) ? { ...at2, unitCost: maybe(0.15) ? '0' : amount(60), quantity: maybe(0.5) ? null : amount(30), amount: null } : { ...at2, unitCost: maybe(0.2) ? amount(60) : null, quantity: `${maybe(0.1) ? '-' : ''}${amount(30)}`.replace(/^-0$/, '0'), amount: maybe(0.15) ? '0' : amount(900) };
            })));
            purchases = { lines, currency: currency(), vatRate: vat(maybe(0.4)) };
            purchasesId = await dataset('PURCHASE_COSTS', lines, { currency: purchases.currency, from: '2025-01-01', day: '2026-12-31' });
        }
        const groups = maybe(0.3) ? one([['Гуми'], ['Tyres', null], [null]]) : null;
        const smallest = { amount: one(['0', '1', '250.5']), percent: one(['0', '10']) };
        const run = await make(id, {
            groups,
            smallest,
            selling: selling && (selling.from === 'PRICE_LIST' ? fromPrices(sellingId, { sellingCost: selling.sellingCost, completionCost: selling.completionCost, vatRate: selling.vatRate, discount: selling.discount, later: selling.later }) : fromSales(sellingId, { sellingCost: selling.sellingCost, completionCost: selling.completionCost, vatRate: selling.vatRate, firstDay: selling.firstDay, lastDay: selling.lastDay, smallestShare: selling.smallestShare })),
            purchases: purchases && lastBought(purchasesId, purchases.vatRate),
        });
        await expectSame(run, { listDay: '2025-12-31', list, listCurrency, groups, selling, purchases, smallest, ownArithmetic: unitCosts && amounts });
    });
});

describe('numbers at their edges', () => {
    it('rounds half a millionth away from zero, and an amount once', async () => {
        // 0.000001 × 0.5 = 0.0000005, which is one millionth; 0.4999… of one is none.
        const list = await dataset('STOCK_LIST', [{ itemCode: 'HALF', quantity: '0.5', amount: '1' }, { itemCode: 'UNDER', quantity: '0.499999', amount: '1' }, { itemCode: 'THIRD', quantity: '1', amount: '1' }]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'HALF', unitPrice: '0.000001' }, { itemCode: 'UNDER', unitPrice: '0.000001' }, { itemCode: 'THIRD', unitPrice: '0.000001' }], { vatIncluded: true });
        const rows = await listed(await make(list, { selling: fromPrices(prices, { vatRate: '0' }), smallest: { amount: '0', percent: '0' } }));
        expect([rows.HALF, rows.UNDER].map((row) => row!.ABOVE_SELLING_PRICE!.realisable)).toEqual(['0.000001', '0']);
        // Divided by 1.2 and rounded, then taken 45% of and rounded, it would be 0; at once 0.000000375 is 0 too, and at 60% 0.0000005 is one millionth.
        const gross = await listed(await make(list, { selling: fromPrices(prices, { vatRate: '20', sellingCost: '40' }), smallest: { amount: '0', percent: '0' } }));
        expect(gross.THIRD!.ABOVE_SELLING_PRICE!.realisable).toBe('0.000001');
    });

    it('keeps every digit of amounts of twenty digits, and a quotient a hair from the middle', async () => {
        const big = '999999999999999.999999';
        const list = await dataset('STOCK_LIST', [{ itemCode: 'BIG', quantity: '3', amount: big }, { itemCode: 'BIG2', quantity: big, amount: big }, { itemCode: 'HAIR', quantity: '1', amount: '2' }]);
        const sales = await dataset('SALES_LINES', [
            { itemCode: 'BIG', onDate: '2026-01-05', quantity: '7', amount: '999999999999999.999997' },
            { itemCode: 'BIG2', onDate: '2026-01-05', quantity: '999999999999999.999997', amount: '999999999999998.999999' },
            // 1.0000004999999999999995 to a piece: under the middle, and a division cut off at sixteen digits puts it on it.
            { itemCode: 'HAIR', onDate: '2026-01-05', quantity: '999999000000000', amount: '999999499999499.999999' },
        ], { ...sold, vatIncluded: false });
        const rows = await listed(await make(list, { selling: fromSales(sales, { smallestShare: '0' }), smallest: { amount: '0', percent: '0' } }));
        const exact = (amount: string, pieces: string, quantity: string) => {
            const [n, d] = [toMillionths(amount) * toMillionths(quantity), toMillionths(pieces)];
            return fromMillionths((n * BigInt(2) + d) / (d * BigInt(2)));
        };
        expect(rows.BIG!.ABOVE_SELLING_PRICE!.realisable).toBe(exact('999999999999999.999997', '7', '3'));
        expect(rows.BIG2!.ABOVE_SELLING_PRICE!.realisable).toBe(exact('999999999999998.999999', '999999999999999.999997', big));
        expect(rows.HAIR!.ABOVE_SELLING_PRICE!.realisable).toBe(exact('999999499999499.999999', '999999000000000', '1'));
        expect(rows.HAIR!.ABOVE_SELLING_PRICE!.realisable).toBe('1');
    });

    it('lists what is above the smallest difference, not what is equal to it, and asks both', async () => {
        const list = await dataset('STOCK_LIST', [{ itemCode: 'EQ', quantity: '1', amount: '100' }, { itemCode: 'OVER', quantity: '1', amount: '100.01' }]);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'EQ', unitPrice: '90' }, { itemCode: 'OVER', unitPrice: '90' }], { vatIncluded: false });
        const codes = async (smallest: { amount: string; percent: string }) => Object.keys(await listed(await make(list, { selling: fromPrices(prices), smallest }))).sort();
        expect(await codes({ amount: '10', percent: '0' })).toEqual(['OVER']);
        expect(await codes({ amount: '0', percent: '10' })).toEqual(['OVER']);
        expect(await codes({ amount: '10.01', percent: '0' })).toEqual([]);
        const run = await make(list, { selling: fromPrices(prices), smallest: { amount: '10', percent: '0' } });
        expect(run.figures.selling!.small).toEqual({ items: 1, amount: '10' });
    });
});

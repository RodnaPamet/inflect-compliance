/** A valuation, its items and what it can be made of, as the routes answer them (Infleqt Audit 7c), for the tests of the pages. The figures of the kettle can be worked out again from what its files say. */
import type { ResultRow, ResultsPageView, RunDecisionView, RunView, RunsView } from '@/app-layer/usecases/audit-inventory-runs';

const ANA = { id: 'u-1', name: 'Ana' };
const AT = '2026-01-12T09:00:00.000Z';
export const NOTHING = { items: 0, amount: '0' };

export const runView = (over: Partial<RunView> = {}): RunView => ({
    id: 'r-1', number: 2, procedure: 'VALUATION', formulaVersion: 1,
    list: { datasetId: 'd-1', label: 'Stock at year end', day: '2025-12-31', currency: 'EUR', contentHash: 'c0ffee', deleted: false },
    sources: [
        { role: 'PRICE', datasetId: 'd-2', label: 'Prices for shops', contentHash: 'feed02', currency: 'EUR', deleted: false },
        { role: 'PURCHASES', datasetId: 'd-3', label: 'Bought in 2025', contentHash: 'feed03', currency: 'EUR', deleted: false },
    ],
    parameters: {
        groups: null,
        selling: { from: 'PRICE_LIST', datasetId: 'd-2', sellingCost: '5', completionCost: '0', vatRate: '20', discount: '10', later: { days: 60, used: true } },
        purchases: { datasetId: 'd-3', vatRate: null },
        smallest: { amount: '10', percent: '1' },
    },
    figures: {
        all: { items: 40, value: '100000' }, nothingInStock: 3,
        selling: {
            found: 32, unitNotNamed: 2, tested: { items: 30, value: '75000' }, soldValue: null, above: { items: 2, amount: '961' }, small: { items: 4, amount: '12.5' },
            notTested: [{ why: 'NOT_IN_PRICES', items: 6, value: '20000' }, { why: 'COST_INCOMPLETE', items: 1, value: '5000' }], signs: { LOWER_PRICE_LATER: 1, FEW_SOLD: 0, RETURNS_LEFT_OUT: 0 },
        },
        purchases: { found: 20, unitNotNamed: 0, tested: { items: 18, value: '50000' }, above: { items: 1, amount: '200' }, small: NOTHING, notTested: [{ why: 'NOT_IN_PURCHASES', items: 19, value: '45000' }], signs: { FREE_GOODS: 1 }, decimals: 2 },
        arithmetic: { lines: 60, tooHigh: { items: 1, amount: '90' }, tooLow: { items: 1, amount: '30' }, small: NOTHING, decimals: 2 },
        listed: { ABOVE_SELLING_PRICE: 2, ABOVE_LAST_PURCHASE: 1, DOES_NOT_MULTIPLY: 2, NOT_TESTED: 7 },
    },
    warnings: [], decided: { ABOVE_SELLING_PRICE: { items: 0, amount: '0', explained: '0' }, ABOVE_LAST_PURCHASE: { items: 0, amount: '0', explained: '0' }, DOES_NOT_MULTIPLY: { items: 0, amount: '0', explained: '0' } },
    conclusion: null, setAside: null, madeAt: AT, madeBy: ANA,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, newestId: 'r-1', formulasChanged: false,
    damaged: [], conclusions: [], conclusionOutOfDate: false, lastSignOff: 0, standsOn: 'stand-1', can: { record: true, review: false, export: true }, ...over,
});

/** 21.60 with VAT is 18 without, 16.20 after the discount and 15.39 after the costs: 1,539 for all hundred, carried at 2,000. */
export const resultRow = (over: Partial<ResultRow> = {}): ResultRow => ({
    outcome: 'ABOVE_SELLING_PRICE', rank: 1, code: 'K-100', name: 'Copper kettle', group: 'Kitchen', unit: 'pcs', quantity: '100', value: '2000', valueEach: '20', signs: [], sellingWhyNot: null, purchaseWhyNot: null,
    netPrice: '16.2', priceOn: '2025-10-01', laterPrice: null, laterPriceOn: null, realisable: '1539', realisableEach: '15.39', excess: '461', quantitySold: null, quantityReturned: null, priceLow: null, priceHigh: null,
    purchaseCost: '18', purchaseOn: '2025-11-05', purchaseExcess: '200', multiplied: null, priceInFile: '21.6', laterPriceInFile: null, costInFile: '900', costPieces: '50',
    damaged: [], about: '461', decisions: [], left: '461', canDecide: true, ...over,
});
export const runDecision = (over: Partial<RunDecisionView> = {}): RunDecisionView => ({ ordinal: 1, about: '461', explained: '0', code: 'ERROR', note: 'The client agrees', by: ANA, at: AT, ...over });
export const resultsPage = (rows: ResultRow[] = [resultRow(), resultRow({ rank: 2, code: 'K-200', name: null, group: null, about: '500', left: '500', excess: '500' })], over: Partial<ResultsPageView> = {}): ResultsPageView => ({ rows, nextAfter: null, listed: rows.length, ...over });

const choice = { currency: 'EUR', rows: 900, why: null };
export const runsView = (over: Partial<RunsView> = {}): RunsView => ({
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, runs: [], newestId: null,
    choices: {
        stockLists: [{ ...choice, datasetId: 'd-1', label: 'Stock at year end', day: '2025-12-31', ownArithmetic: true }],
        priceLists: [{ ...choice, datasetId: 'd-2', label: 'Prices for shops', vatIncluded: true, periodStart: null, periodEnd: '2025-12-31' }],
        sales: [{ ...choice, datasetId: 'd-4', label: 'Sold in winter', vatIncluded: false, periodStart: '2025-10-01', periodEnd: '2026-02-28' }],
        purchases: [{ ...choice, datasetId: 'd-3', label: 'Bought in 2025', periodStart: '2025-01-01', periodEnd: '2025-12-31', costHeader: 'Price with VAT', headerSaysVat: 'INCLUDED' }],
    },
    can: { make: true }, ...over,
});

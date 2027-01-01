/** A valuation, its items and what it can be made of, as the routes answer them (Infleqt Audit 7c), for the tests of the pages. The figures of the kettle can be worked out again from what its files say. */
import type { ResultRow, ResultsPageView, RunDecisionView, RunFiguresThen, RunView, RunsView } from '@/app-layer/usecases/audit-inventory-runs';

const ANA = { id: 'u-1', name: 'Ana' };
const AT = '2026-01-12T09:00:00.000Z';
export const NOTHING = { items: 0, amount: '0' };
const file = { currency: 'EUR', day: '2025-12-31', warnings: [], rowsRemoved: false, deleted: false };
export const NO_DECISIONS = { items: 0, amount: '0', explained: '0' };

export const runView = (over: Partial<RunView> = {}): RunView => ({
    id: 'r-1', number: 2, procedure: 'VALUATION', formulaVersion: 1,
    list: { ...file, datasetId: 'd-1', label: 'Stock at year end', contentHash: 'c0ffee', kind: 'STOCK_LIST' },
    sources: [
        { role: 'PRICE', datasetId: 'd-2', label: 'Prices for shops', contentHash: 'feed02', ...file, kind: 'PRICE_LIST' },
        { role: 'PURCHASES', datasetId: 'd-3', label: 'Bought in 2025', contentHash: 'feed03', ...file, kind: 'PURCHASE_COSTS' },
    ],
    parameters: {
        groups: null,
        selling: { from: 'PRICE_LIST', datasetId: 'd-2', sellingCost: '5', completionCost: '0', vatRate: '20', discount: '10', later: { days: 60, used: true } },
        purchases: { datasetId: 'd-3', vatRate: null },
        smallest: { amount: '10', percent: '1' },
    },
    figures: {
        all: { items: 40, value: '99000' }, aboveZero: { items: 36, value: '100000' }, belowZero: { items: 1, value: '-1000' }, unknown: 1, marked: 1, nothingInStock: 3,
        selling: {
            found: 32, tested: { items: 30, value: '74500', aboveZero: '75000' }, soldValue: null, above: { items: 2, amount: '961' }, small: { items: 4, amount: '12.5' },
            notTested: [{ why: 'NOT_IN_PRICES', items: 6, value: '20000', unknown: 0 }, { why: 'COST_INCOMPLETE', items: 1, value: '5000', unknown: 1 }],
            signs: { LOWER_PRICE_LATER: 1, ONLY_LATER_PRICE: 0, FEW_SOLD: 0, RETURNS_LEFT_OUT: 0, SALES_CANCELLED: 0, UNIT_NOT_IN_LIST: 2, UNIT_NOT_IN_PRICES: 0 },
        },
        purchases: { found: 20, tested: { items: 18, value: '50000', aboveZero: '50000' }, above: { items: 1, amount: '200' }, small: NOTHING, notTested: [{ why: 'NOT_IN_PURCHASES', items: 19, value: '45000', unknown: 0 }], signs: { FREE_GOODS: 1, UNIT_NOT_IN_LIST: 2, UNIT_NOT_IN_PURCHASES: 0 }, decimals: 2, amountDecimals: 2 },
        arithmetic: { lines: 60, tooHigh: { items: 1, amount: '90' }, tooLow: { items: 1, amount: '30' }, small: NOTHING, evenOut: { items: 1, amount: '40' }, decimals: 2 },
        listed: { ABOVE_SELLING_PRICE: 2, ABOVE_LAST_PURCHASE: 1, DOES_NOT_MULTIPLY: 2, MARKED: 1, NOT_TESTED: 7, NOT_COMPARED_WITH_PURCHASE: 19 },
    },
    warnings: [], decided: { ABOVE_SELLING_PRICE: NO_DECISIONS, ABOVE_LAST_PURCHASE: NO_DECISIONS, DOES_NOT_MULTIPLY: NO_DECISIONS },
    conclusion: null, setAside: null, madeAt: AT, madeBy: ANA,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, newer: null, formulasChanged: false, requestsReopened: [],
    damaged: [], conclusions: [], conclusionOutOfDate: false, changedSince: null, lastSignOff: 0, standsOn: 'stand-1', can: { record: true, review: false, export: true }, ...over,
});

/** What it said when somebody concluded. */
export const figuresThen = (over: Partial<RunFiguresThen> = {}): RunFiguresThen => ({
    tested: { all: { items: 40, value: '100000' }, selling: { items: 30, value: '75000' }, purchases: { items: 18, value: '50000' }, ownRows: 60 },
    found: { ABOVE_SELLING_PRICE: { items: 2, amount: '961', decided: NO_DECISIONS }, ABOVE_LAST_PURCHASE: { ...NOTHING, decided: NO_DECISIONS }, DOES_NOT_MULTIPLY: { ...NOTHING, decided: NO_DECISIONS } },
    notTested: { items: 7, value: '25000', unknown: 1 }, damaged: [], ...over,
});

/** 21.60 with VAT is 18 without, 16.20 after the discount and 15.39 after the costs: 1,539 for all hundred, carried at 2,000. */
export const resultRow = (over: Partial<ResultRow> = {}): ResultRow => ({
    outcome: 'ABOVE_SELLING_PRICE', rank: 1, code: 'K-100', name: 'Copper kettle', group: 'Kitchen', unit: 'pcs', quantity: '100', value: '2000', valueEach: '20', signs: [], sellingWhyNot: null, purchaseWhyNot: null,
    netPrice: '16.2', priceOn: '2025-10-01', laterPrice: null, laterPriceOn: null, realisable: '1539', realisableEach: '15.39', excess: '461', quantitySold: null, quantityReturned: null, quantityCancelled: null, priceCorrections: null, priceLow: null, priceHigh: null,
    purchaseCost: '18', purchaseOn: '2025-11-05', purchaseExcess: '200', multiplied: null, priceInFile: '21.6', laterPriceInFile: null, costInFile: '900', costPieces: '50', rowsCompared: null, rowsQuantity: null, rowsUnitCost: null, rowsMultiplied: null, rowsAmount: null, rowsApart: null,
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

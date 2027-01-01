/** A count brought to another day, its lines and what it can be made of, as the routes answer them (Infleqt Audit 7e), for the tests of the pages. */
import type { ComparisonResultRow, ComparisonRunView } from '@/app-layer/services/audit-inventory-comparison-runs';
import type { ComparisonResultsPageView, ComparisonRunsView } from '@/app-layer/usecases/audit-inventory-comparison';

const ANA = { id: 'u-1', name: 'Ana' };
const AT = '2026-01-12T09:00:00.000Z';
const file = { currency: 'EUR', day: '2025-12-31', warnings: [], rowsRemoved: false, deleted: false };
const NO_DECISIONS = { items: 0, amount: '0', explained: '0' };
const at = (lines: number, value: string, withoutValue = 0) => ({ lines, value, withoutValue });

export const comparisonView = (over: Partial<ComparisonRunView> = {}): ComparisonRunView => ({
    id: 'r-1', number: 2, procedure: 'COUNT_COMPARISON', formulaVersion: 1,
    list: { ...file, datasetId: 'd-1', label: 'Stock at year end', contentHash: 'c0ffee', kind: 'STOCK_LIST' },
    sources: [{ role: 'MOVEMENTS', datasetId: 'd-5', label: 'Movements January', contentHash: 'feed05', ...file, day: '2026-01-31', kind: 'STOCK_MOVEMENTS' }],
    parameters: { countId: 'c-1', listDatasetId: 'd-1', listIsCountsOwn: true, datasetIds: ['d-5'], leftOut: ['INV'] },
    figures: {
        lines: 12,
        outcomes: { SHORTAGE: at(2, '-400'), SURPLUS: at(1, '50'), EQUAL: at(8, '0'), NOT_COMPARED: at(1, '0') },
        notCompared: [{ why: 'PARTS_ON_DIFFERENT_DAYS', lines: 1 }],
        comparedBy: [{ by: 'PLACE', lines: 9 }, { by: 'NO_MOVEMENT', lines: 2 }],
        used: { lines: 40, value: '900', withoutValue: 0 },
        leftOut: { lines: 3, quantity: '5', value: '100' },
        firstDayReceipts: 2,
        days: { from: '2026-01-01', to: '2026-01-08' },
        lastDay: '2026-01-08',
    },
    warnings: ['FIRST_DAY_RECEIPTS'], decided: { SHORTAGE: NO_DECISIONS, SURPLUS: NO_DECISIONS },
    count: { id: 'c-1', number: 1, label: 'Main warehouse', listDay: '2025-12-31' },
    madeBeforeLastChange: false,
    conclusion: null, setAside: null, madeAt: AT, madeBy: ANA,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, formulasChanged: false, requestsReopened: [],
    projection: null, draw: null, notCompared: [{ outcome: 'NOT_COMPARED', rank: 1, code: 'K-300', place: 'A', why: 'PARTS_ON_DIFFERENT_DAYS' }],
    conclusions: [], conclusionOutOfDate: false, lastSignOff: 0, standsOn: 'stand-1', can: { record: true, review: false, export: true }, ...over,
} as ComparisonRunView);

export const comparisonRow = (over: Partial<ComparisonResultRow> = {}): ComparisonResultRow => ({
    outcome: 'SHORTAGE', rank: 1, lineId: 'l-1', code: 'K-100', name: 'Copper kettle', group: 'Kitchen', unit: 'pcs', place: 'A', basis: 'DRAWN',
    counted: '120', adjusted: '120', edgeOn: '2026-01-08', moved: '-25', atListDay: '95', listQuantity: '100', listValue: '2000',
    difference: '-5', differenceValue: '-100', comparedBy: 'PLACE', whyNot: null, signs: [],
    about: '-5', decisions: [], left: '-5', canDecide: true, ...over,
});

export const comparisonPage = (rows: ComparisonResultRow[] = [comparisonRow(), comparisonRow({ rank: 2, lineId: 'l-2', code: 'K-200', name: null, difference: '-2', about: '-2', left: '-2' })]): ComparisonResultsPageView => ({ rows, nextAfter: null, listed: rows.length });

export const comparisonsView = (over: Partial<ComparisonRunsView> = {}): ComparisonRunsView => ({
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, runs: [],
    choices: {
        counts: [{ countId: 'c-1', number: 1, label: 'Main warehouse', ownListId: 'd-1', listDay: '2025-12-31', countedOn: '2026-01-08', setAside: false }],
        stockLists: [{ datasetId: 'd-1', label: 'Stock at year end', rows: 900, day: '2025-12-31', why: null }],
        movements: [{ datasetId: 'd-5', label: 'Movements January', rows: 5000, why: null, periodStart: '2026-01-01', periodEnd: '2026-01-31', flowBy: 'TYPE', types: [{ type: 'SALE', flow: 'OUT', lines: 4000, quantity: '9000' }, { type: 'INV', flow: 'IN', lines: 3, quantity: '5' }], tooManyTypes: false }],
    },
    can: { make: true }, ...over,
});

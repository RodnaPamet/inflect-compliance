/** An ageing, its items and what it can be made of, as the routes answer them (Infleqt Audit 7d), for the tests of the pages. */
import type { AgeingResultRow, AgeingRunView } from '@/app-layer/services/audit-inventory-ageing-runs';
import type { AgeingResultsPageView, AgeingRunsView } from '@/app-layer/usecases/audit-inventory-ageing';

const ANA = { id: 'u-1', name: 'Ana' };
const AT = '2026-01-12T09:00:00.000Z';
const file = { currency: 'EUR', day: '2025-12-31', warnings: [], rowsRemoved: false, deleted: false };
const NO_DECISIONS = { items: 0, amount: '0', explained: '0' };
const at = (items: number, value: string) => ({ items, value });

export const ageingView = (over: Partial<AgeingRunView> = {}): AgeingRunView => ({
    id: 'r-1', number: 3, procedure: 'AGEING', formulaVersion: 1,
    list: { ...file, datasetId: 'd-1', label: 'Stock at year end', contentHash: 'c0ffee', kind: 'STOCK_LIST' },
    sources: [{ role: 'MOVEMENTS', datasetId: 'd-5', label: 'Movements 2025', contentHash: 'feed05', ...file, kind: 'STOCK_MOVEMENTS' }],
    parameters: { groups: null, source: { from: 'MOVEMENTS', datasetIds: ['d-5'], basis: 'LAST_ISSUE', leftOut: ['INV'] }, slowDays: 180, obsoleteDays: 365, yearsLimit: '2' },
    figures: {
        all: at(40, '99000'), nothingInStock: 2, moving: at(30, '70000'),
        found: { OBSOLETE: at(3, '9000'), SLOW: at(4, '12000'), MANY_YEARS_OF_STOCK: at(2, '6000') },
        obsoleteUnknown: at(1, '1000'), atLeast: 1, notTested: [{ why: 'QUANTITY_NOT_POSITIVE', items: 1, value: '-200' }], unknown: 1,
        leftOut: { lines: 12, quantity: '40', value: '800' }, movedAfter: 1, firstDay: '2025-01-01', lastDay: '2025-12-31', yearDays: 365,
        listed: { OBSOLETE: 3, SLOW: 4, MANY_YEARS_OF_STOCK: 2, NOT_TESTED: 1 },
    },
    warnings: ['DATA_ENDS_EARLIER'], decided: { OBSOLETE: NO_DECISIONS, SLOW: NO_DECISIONS, MANY_YEARS_OF_STOCK: NO_DECISIONS },
    conclusion: null, setAside: null, madeAt: AT, madeBy: ANA,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, newer: null, formulasChanged: false, requestsReopened: [],
    conclusions: [], conclusionOutOfDate: false, changedSince: null, lastSignOff: 0, standsOn: 'stand-1', can: { record: true, review: false, export: true }, ...over,
} as AgeingRunView);

export const ageingRow = (over: Partial<AgeingResultRow> = {}): AgeingResultRow => ({
    outcome: 'OBSOLETE', rank: 1, code: 'K-100', name: 'Copper kettle', group: 'Kitchen', unit: 'pcs', quantity: '100', value: '2000', signs: [], whyNot: null,
    lastOutOn: '2024-06-30', lastMovementOn: '2025-11-02', agedFromOn: '2024-06-30', ageDays: 549, ageAtLeast: false, receivedSince: '5', issuedInYear: '0', yearsOfStock: null,
    about: '2000', decisions: [], left: '2000', canDecide: true, ...over,
});

export const ageingPage = (rows: AgeingResultRow[] = [ageingRow(), ageingRow({ rank: 2, code: 'K-200', name: null, group: null, ageAtLeast: true, ageDays: 364, signs: ['OBSOLETE_UNKNOWN'] })]): AgeingResultsPageView => ({ rows, nextAfter: null, listed: rows.length });

export const ageingsView = (over: Partial<AgeingRunsView> = {}): AgeingRunsView => ({
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, runs: [], newestId: null,
    choices: {
        stockLists: [{ datasetId: 'd-1', label: 'Stock at year end', rows: 900, day: '2025-12-31', why: null, ownDates: false }],
        movements: [{ datasetId: 'd-5', label: 'Movements 2025', rows: 5000, why: null, periodStart: '2025-01-01', periodEnd: '2025-12-31', flowBy: 'TYPE', types: [{ type: 'SALE', flow: 'OUT', lines: 4000, quantity: '9000' }, { type: 'INV', flow: 'IN', lines: 12, quantity: '40' }], tooManyTypes: false }],
    },
    can: { make: true }, ...over,
});

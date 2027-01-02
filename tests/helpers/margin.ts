/** A margin and its products, as the routes answer them (Infleqt Audit 8a), for the tests of the pages. */
import type { MarginResultsPageView, MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';

const figure = { lines: 1, revenueLines: 1, costedLines: 1, purchaseCostedLines: 0, quantity: '3', revenue: '30', cost: '20', margin: '10' };
const NONE = { items: 0, amount: '0.00', explained: '0.00' };
const AT = '2026-01-12T09:00:00.000Z';

export const marginView = (over: Partial<MarginRunView> = {}): MarginRunView => ({
    id: 'r-1', number: 1, procedure: 'MARGIN', formulaVersion: 1,
    list: { datasetId: 'd-1', label: 'Sales 2025', contentHash: 'c0ffee', kind: 'SALES_LINES', currency: 'EUR', day: '2025-12-31', warnings: [], rowsRemoved: false, deleted: false },
    sources: [], conclusion: null, setAside: null, madeAt: AT, madeBy: { id: 'u-1', name: 'Ana' },
    parameters: { period: 'YEAR', groups: null, vatRate: null, purchases: null },
    figures: {
        all: { ...figure, items: 1, groups: 1 },
        periods: [{ ...figure, startOn: '2025-01-01', endOn: '2025-12-31', partial: false }],
        groups: [{ group: 'G1', all: figure, periods: [{ ...figure, startOn: '2025-01-01' }] }],
        otherGroups: null, listed: 1,
    },
    warnings: [], decided: { NEGATIVE: NONE, BELOW_COST: NONE, THIN: NONE, SHARP_MOVE: NONE },
    reconciled: { state: 'NOT_CHECKED', checks: [
        { check: 'LINES', state: 'NOT_CHECKED', why: 'MADE_BEFORE' }, { check: 'REVENUE', state: 'NOT_CHECKED', why: 'MADE_BEFORE' }, { check: 'OWN_COST', state: 'NOT_CHECKED', why: 'MADE_BEFORE' },
        { check: 'PERIODS', state: 'MATCH', run: { lines: 1, amount: '30' }, against: { lines: 1, amount: '30' } },
        { check: 'GROUPS', state: 'MATCH', run: { lines: 1, amount: '30' }, against: { lines: 1, amount: '30' } },
    ] },
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, requestsReopened: [], newer: null, formulasChanged: false,
    conclusions: [], conclusionOutOfDate: false, changedSince: null, lastSignOff: 0, standsOn: 'x', can: { record: true, review: false, export: true }, ...over,
});

export const marginPage = (): MarginResultsPageView => ({
    rows: [{ outcome: 'LISTED', rank: 1, code: 'B', name: 'Kettle', group: 'G1', unit: 'pcs', ...figure, periods: [{ ...figure, startOn: '2025-01-01' }], shortfall: null, belowCostLines: null, movedFromOn: null, movedToOn: null, decisions: [], left: null, canDecide: false }],
    nextAfter: null, listed: 1,
});

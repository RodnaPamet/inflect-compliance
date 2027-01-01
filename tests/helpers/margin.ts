/** A margin and its products, as the routes answer them (Infleqt Audit 8a), for the tests of the pages. */
import type { MarginResultsPageView, MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';

const figure = { lines: 1, revenueLines: 1, costedLines: 1, purchaseCostedLines: 0, quantity: '3', revenue: '30', cost: '20', margin: '10' };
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
    warnings: [], audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, closed: false, requestsReopened: [], newer: null, formulasChanged: false, can: { record: true }, ...over,
});

export const marginPage = (): MarginResultsPageView => ({
    rows: [{ outcome: 'LISTED', rank: 1, code: 'B', name: 'Kettle', group: 'G1', unit: 'pcs', ...figure, periods: [{ ...figure, startOn: '2025-01-01' }] }],
    nextAfter: null, listed: 1,
});

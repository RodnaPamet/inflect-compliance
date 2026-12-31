/**
 * Infleqt Audit 6b — a page of an import that runs asks again by itself.
 *
 * The other suites hand the pages their data. These run the real SWR over a
 * faked network, because the way it can go wrong is SWR's own: it reads a
 * `refreshInterval` function when the page opens, before there is data, and
 * reads it again only when it is another function.
 */
import * as React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/datasets',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { DatasetDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/DatasetDetailClient';
import { DatasetsClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/DatasetsClient';

let status: string;
const asked = new Map<string, number>();
const dataset = () => ({
    id: 'd-1', auditId: 'a-1', requestId: 'r-1', sourceItemId: 'item-1', datasetKind: 'SALES_LINES', label: 'Sales 2025', status,
    file: { name: 'sales.csv', bytes: 2048, sha256: 'a'.repeat(64), kind: 'csv', sheetName: null },
    presentColumns: ['itemCode'], blankCells: {}, roundedCells: {}, fileRows: 5, leftOutAbove: 0, leftOutBelow: 0, leftOutOfPeriod: 0,
    currency: 'EUR', vatBasis: 'EXCLUDED', periodStart: '2025-01-01', periodEnd: '2025-12-31',
    rowsChecked: 0, rowsTotal: 0, rowsStored: 0, refusedRows: 0, contentHash: null, firstOn: null, lastOn: null,
    totals: { quantity: null, value: null, costValue: null }, valueMissingRows: 0, costMissingRows: 0, valueDerivedRows: 0, costDerivedRows: 0,
    warnings: [], failureCode: status === 'FAILED' ? 'INTERRUPTED' : null, failureLine: null, sameAsId: null,
    createdAt: '2027-01-05T09:00:00.000Z', createdBy: { id: 'u-1', name: 'Ana Auditor' }, finishedAt: null, deletedAt: null, deletedBy: null,
    audit: { id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }, request: { id: 'r-1', number: 4, title: 'Sales by line' },
    sourceFile: { deletedAt: null, keptYears: null },
    can: { import: true, readRefusals: true, remove: true },
});

beforeEach(() => {
    jest.useFakeTimers();
    asked.clear();
    status = 'QUEUED';
    window.history.replaceState(null, '', '/t/acme/audits/datasets');
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const path = String(input).replace('/api/t/acme', '');
        asked.set(path, (asked.get(path) ?? 0) + 1);
        const body = path === '/audits' ? { rows: [{ id: 'a-1', title: 'FY2025', status: 'IN_PROGRESS' }], truncated: false } : path.includes('?auditId=') ? { datasets: [dataset()], nextCursor: null } : dataset();
        return { ok: true, status: 200, json: async () => body };
    }) as never;
});
afterEach(() => {
    cleanup();
    jest.useRealTimers();
});

/** In small steps, so an answer is read and drawn before the next timer. */
async function pass(ms: number): Promise<void> {
    for (let i = 0; i < ms; i += 100) await act(async () => { await jest.advanceTimersByTimeAsync(100); });
}

it.each([
    ['one import', '/audits/datasets/d-1', <DatasetDetailClient key="one" tenantSlug="acme" datasetId="d-1" />],
    ['the list', '/audits/datasets?auditId=a-1', <DatasetsClient key="list" tenantSlug="acme" mayImport />],
])('%s asks again until the import has ended, and then no more', async (_name, path, page) => {
    render(<SWRConfig value={{ provider: () => new Map() }}>{page}</SWRConfig>);
    await pass(500);
    expect(asked.get(path)).toBe(1);
    await pass(7_000);
    expect(asked.get(path)).toBe(3);
    status = 'FAILED';
    await pass(3_000);
    expect(asked.get(path)).toBe(4);
    await pass(30_000);
    expect(asked.get(path)).toBe(4);
});

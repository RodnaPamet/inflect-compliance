/**
 * CRM's sales report routes (Inflect Business P11.1): each asks `crm.view`
 * before the usecase, passes only the filters the report takes, and the export
 * answers CSV. The figures are proved against the database in
 * `tests/integration/crm-sales-metrics.test.ts`.
 */
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: Array<{ fn: string; args: unknown[] }> = [];
const record = (fn: string, result: (args: unknown[]) => unknown) =>
    jest.fn(async (...args: unknown[]) => {
        calls.push({ fn, args });
        return result(args);
    });
jest.mock('@/app-layer/usecases/crm/sales-metrics', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/sales-metrics'),
    getCrmSalesMetrics: record('metrics', () => ({ dictionaryVersion: 1 })),
    listCrmSalesMetricRecords: record('records', () => ({ kind: 'DEALS', records: [], nextCursor: null })),
    exportCrmSalesMetricRecords: record('export', () => ({ filename: 'sales-open_value.csv', csv: 'a,b\r\n', rows: 0 })),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as metrics from '@/app/api/t/[tenantSlug]/crm/reports/metrics/route';
import * as records from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/records/route';
import * as exported from '@/app/api/t/[tenantSlug]/crm/reports/metrics/[metricId]/export/route';

function ctx(over: Record<string, boolean> = {}) {
    const base = getPermissionsForRole('EDITOR');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'EDITOR',
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, ...over } },
        heldModules: ['CRM'],
    };
}
const get = (url: string) => new NextRequest(`http://localhost${url}`, { method: 'GET' });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const metric = { params: Promise.resolve({ tenantSlug: 'acme', metricId: 'open_value' }) };
const BASE = '/api/t/acme/crm/reports/metrics';

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the sales report routes', () => {
    it('read the figures with the report’s filters and drop anything else', async () => {
        const res = await metrics.GET(
            get(`${BASE}?from=2026-01-01&to=2026-03-31&timeZone=Europe/Sofia&pipelineId=p1&ownerUserId=me&currency=EUR&tenantId=tenant-B&stageId=s1`),
            slug,
        );
        expect(res.status).toBe(200);
        expect(calls[0]).toStrictEqual({
            fn: 'metrics',
            args: [
                expect.anything(),
                { from: '2026-01-01', to: '2026-03-31', timeZone: 'Europe/Sofia', pipelineId: 'p1', ownerUserId: 'me', currency: 'EUR' },
            ],
        });
    });

    it('page a figure’s records with the same filters and a cursor', async () => {
        expect((await records.GET(get(`${BASE}/open_value/records?currency=EUR&limit=25&cursor=d1`), metric)).status).toBe(200);
        expect(calls[0]).toStrictEqual({ fn: 'records', args: [expect.anything(), 'open_value', { currency: 'EUR', limit: 25, cursor: 'd1' }] });
        expect((await records.GET(get(`${BASE}/open_value/records?limit=500`), metric)).status).toBe(400);
        expect(calls).toHaveLength(1);
    });

    it('read a period length as a whole number, leaving its bounds to the usecase', async () => {
        expect((await metrics.GET(get(`${BASE}?days=30`), slug)).status).toBe(200);
        expect(calls[0]).toStrictEqual({ fn: 'metrics', args: [expect.anything(), { days: 30 }] });
        expect((await metrics.GET(get(`${BASE}?days=thirty`), slug)).status).toBe(400);
        expect(calls).toHaveLength(1);
    });

    it('export a figure’s records as CSV, without a page size', async () => {
        const res = await exported.GET(get(`${BASE}/open_value/export?currency=EUR&limit=5`), metric);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
        expect(res.headers.get('content-disposition')).toContain('sales-open_value.csv');
        expect(calls[0]).toMatchObject({ fn: 'export', args: [expect.anything(), 'open_value', { currency: 'EUR' }, { locale: expect.any(String) }] });
        expect(calls[0].args[2]).not.toHaveProperty('limit');
    });

    it('refuse a person without CRM’s read before any figure is computed', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ view: false }));
        expect((await metrics.GET(get(BASE), slug)).status).toBe(403);
        expect((await records.GET(get(`${BASE}/open_value/records`), metric)).status).toBe(403);
        expect((await exported.GET(get(`${BASE}/open_value/export`), metric)).status).toBe(403);
        expect(calls).toHaveLength(0);
    });
});

/**
 * CRM's stock routes (Inflect Business P10.2): each asks its key before the
 * usecase, takes a strict body, and answers as documented. The usecases are
 * proved against the database in `tests/integration/crm-stock.test.ts`.
 *
 *   • the connection and its links are the sales manager's
 *     (`crm.team_manage`); an order's availability is any CRM reader's; a
 *     refresh is a deal worker's (`crm.deals_manage`);
 *   • no body can name a quantity, a movement, a status or a workspace;
 *   • a link takes a command id from the body or the header, and answers 201
 *     for a change and 200 for a replay or no change.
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
jest.mock('@/app-layer/usecases/crm/stock-connections', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/stock-connections'),
    listCrmStockConnections: record('listConnections', () => ({ connections: [] })),
    createCrmStockConnection: record('createConnection', () => ({ id: 'conn-1' })),
    getCrmStockConnection: record('getConnection', () => ({ id: 'conn-1' })),
    updateCrmStockConnection: record('updateConnection', () => ({ id: 'conn-1' })),
}));
jest.mock('@/app-layer/usecases/crm/stock-links', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/stock-links'),
    listCrmStockLinks: record('listLinks', () => ({ links: [], nextCursor: null })),
    listCrmStockProviderItems: record('listItems', () => ({ items: [], nextCursor: null })),
    setCrmStockLink: record('setLink', (args) => {
        const input = args[2] as { commandId: string; externalItemId: string | null };
        if (input.externalItemId === 'SAME') return { outcome: 'UNCHANGED', link: null, retired: null, replayed: false };
        return { outcome: input.externalItemId === null ? 'UNLINKED' : 'LINKED', link: null, retired: null, replayed: input.commandId === 'seen-before-1' };
    }),
}));
jest.mock('@/app-layer/usecases/crm/stock-availability', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/stock-availability'),
    getCrmOrderAvailability: record('availability', () => ({ orderId: 'order-1', connection: null, readAt: null, lines: [] })),
}));
jest.mock('@/app-layer/usecases/crm/stock-mirror', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/stock-mirror'),
    refreshCrmStockMovements: record('refresh', () => ({ outcome: 'NO_CONNECTION' })),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_STOCK_REFRESH_PAGES_MAX, CRM_STOCK_REFRESH_PAGE_SIZE } from '@/app-layer/usecases/crm/stock-mirror';
import { CRM_ORDER_MOVEMENTS_SHOWN } from '@/app-layer/usecases/crm/stock-fulfilment';
import { CRM_STOCK_READ_OUTCOMES } from '@/app-layer/usecases/crm/stock-connections';
import * as connections from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/route';
import * as connection from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/route';
import * as items from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/items/route';
import * as links from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/links/route';
import * as availability from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/availability/route';
import * as refresh from '@/app/api/t/[tenantSlug]/crm/stock-refresh/route';

function ctx(role: 'ADMIN' | 'EDITOR' = 'EDITOR', over: Record<string, boolean> = {}) {
    const base = getPermissionsForRole(role);
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role,
        permissions: { canRead: true, canWrite: true, canAdmin: role === 'ADMIN', canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, ...over } },
        heldModules: ['CRM'],
    };
}
const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...headers },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const conn = { params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'conn-1' }) };
const ord = { params: Promise.resolve({ tenantSlug: 'acme', orderId: 'order-1' }) };
const BASE = '/api/t/acme/admin/crm/stock-connections';

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx('ADMIN'));
});

describe('the stock connection routes', () => {
    it('list, create, read and change a connection for a sales manager only', async () => {
        expect((await connections.GET(json(BASE, 'GET'), slug)).status).toBe(200);
        const created = await connections.POST(json(BASE, 'POST', { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' }), slug);
        expect(created.status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'createConnection', args: [expect.anything(), { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' }] });
        expect((await connection.GET(json(`${BASE}/conn-1`, 'GET'), conn)).status).toBe(200);
        expect((await connection.PATCH(json(`${BASE}/conn-1`, 'PATCH', { expectedVersion: 2, disabled: true }), conn)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'updateConnection', args: [expect.anything(), 'conn-1', { expectedVersion: 2, disabled: true }] });

        getTenantCtxMock.mockResolvedValue(ctx('ADMIN', { team_manage: false }));
        const before = calls.length;
        expect((await connections.GET(json(BASE, 'GET'), slug)).status).toBe(403);
        expect((await connections.POST(json(BASE, 'POST', { provider: 'SYNTHETIC', connectionLabel: 'x' }), slug)).status).toBe(403);
        expect((await connection.PATCH(json(`${BASE}/conn-1`, 'PATCH', { expectedVersion: 2, disabled: true }), conn)).status).toBe(403);
        expect(calls).toHaveLength(before);
    });

    it('refuses a provider it does not know, a credential, a figure, a workspace or an empty change', async () => {
        for (const body of [
            { provider: 'ACME_WMS', connectionLabel: 'x' },
            { provider: 'SYNTHETIC', connectionLabel: 'x', apiKey: 'secret' },
            { provider: 'SYNTHETIC', connectionLabel: 'x', tenantId: 'tenant-B' },
            { provider: 'SYNTHETIC', connectionLabel: 'x', movementCursor: 'syn-stock.9' },
        ]) {
            expect((await connections.POST(json(BASE, 'POST', body), slug)).status).toBe(400);
        }
        for (const body of [{ expectedVersion: 2 }, { disabled: true }, { expectedVersion: 2, disabled: true, provider: 'SYNTHETIC' }]) {
            expect((await connection.PATCH(json(`${BASE}/conn-1`, 'PATCH', body), conn)).status).toBe(400);
        }
        expect(calls).toHaveLength(0);
    });
});

describe('the item link routes', () => {
    it('lists links and the provider’s items for a sales manager', async () => {
        expect((await links.GET(json(`${BASE}/conn-1/links?limit=5&ignored=1`, 'GET'), conn)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'listLinks', args: [expect.anything(), 'conn-1', { limit: 5 }] });
        expect((await items.GET(json(`${BASE}/conn-1/items?search=bolt`, 'GET'), conn)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'listItems', args: [expect.anything(), 'conn-1', { search: 'bolt' }] });
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR'));
        expect((await items.GET(json(`${BASE}/conn-1/items`, 'GET'), conn)).status).toBe(403);
    });

    it('takes the command id from the body or the header, and answers 201, or 200 for a replay or no change', async () => {
        const url = `${BASE}/conn-1/links`;
        const body = { productId: 'prod-1', externalItemId: 'ITEM-1', expectedLinkId: null };
        expect((await links.POST(json(url, 'POST', body), conn)).status).toBe(400);
        expect(calls).toHaveLength(0);
        expect((await links.POST(json(url, 'POST', { ...body, commandId: 'cmd-1' }), conn)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'setLink', args: [expect.anything(), 'conn-1', { ...body, commandId: 'cmd-1' }] });
        expect((await links.POST(json(url, 'POST', body, { 'Idempotency-Key': 'seen-before-1' }), conn)).status).toBe(200);
        expect(calls[1]).toMatchObject({ args: [expect.anything(), 'conn-1', { commandId: 'seen-before-1' }] });
        expect((await links.POST(json(url, 'POST', { ...body, externalItemId: 'SAME', commandId: 'cmd-2' }), conn)).status).toBe(200);
        expect((await links.POST(json(url, 'POST', { ...body, externalItemId: null, expectedLinkId: 'link-1', commandId: 'cmd-3' }), conn)).status).toBe(201);
        expect((await links.POST(json(url, 'POST', { ...body, commandId: 'cmd-4', unitLabel: 'kg' }), conn)).status).toBe(400);
    });
});

describe('availability and the refresh', () => {
    it('reads an order’s availability for any CRM reader, and never for one without CRM’s read', async () => {
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR'));
        expect((await availability.GET(json('/api/t/acme/crm/orders/order-1/availability', 'GET'), ord)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'availability', args: [expect.anything(), 'order-1'] });
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR', { view: false }));
        expect((await availability.GET(json('/api/t/acme/crm/orders/order-1/availability', 'GET'), ord)).status).toBe(403);
        expect(calls).toHaveLength(1);
    });

    it('refreshes for a deal worker with an empty body, and refuses anything in it', async () => {
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR'));
        expect((await refresh.POST(json('/api/t/acme/crm/stock-refresh', 'POST', {}), slug)).status).toBe(200);
        expect((await refresh.POST(json('/api/t/acme/crm/stock-refresh', 'POST', { cursor: 'syn-stock.0' }), slug)).status).toBe(400);
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR', { deals_manage: false }));
        expect((await refresh.POST(json('/api/t/acme/crm/stock-refresh', 'POST', {}), slug)).status).toBe(403);
        expect(calls.map((c) => c.fn)).toEqual(['refresh']);
    });

    it('bounds what one refresh reads and what an order shows', () => {
        expect(CRM_STOCK_REFRESH_PAGES_MAX * CRM_STOCK_REFRESH_PAGE_SIZE).toBe(500);
        expect(CRM_ORDER_MOVEMENTS_SHOWN).toBe(50);
        expect([...CRM_STOCK_READ_OUTCOMES]).toEqual(['CAUGHT_UP', 'MORE_TO_READ', 'PROVIDER_FAILED', 'UNREADABLE_SOURCE', 'CURSOR_MOVED']);
    });
});

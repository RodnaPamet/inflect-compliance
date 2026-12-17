/**
 * CRM's accounting connection and link routes (Inflect Business P07.2): each
 * asks `crm.finance_review` before the usecase, takes a link's command id from
 * the body or the header, answers 201 or 200, and refuses a body naming a
 * credential, a capability result, a link basis or a workspace. The usecases
 * themselves are proved against the database in
 * `tests/integration/crm-accounting-connections.test.ts`.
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
jest.mock('@/app-layer/usecases/crm/accounting-connections', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/accounting-connections'),
    listCrmAccountingConnections: record('list', () => ({ connections: [] })),
    getCrmAccountingConnection: record('get', () => ({ id: 'conn-1' })),
    createCrmAccountingConnection: record('create', () => ({ id: 'conn-1' })),
    updateCrmAccountingConnection: record('update', () => ({ id: 'conn-1' })),
    checkCrmAccountingConnection: record('check', () => ({ id: 'conn-1' })),
}));
jest.mock('@/app-layer/usecases/crm/accounting-links', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/accounting-links'),
    listCrmAccountingLinks: record('links', () => ({ links: [], nextCursor: null })),
    setCrmAccountingLink: record('link', (args) => {
        const input = args[2] as { commandId: string; externalId: string | null };
        return { outcome: input.externalId === null ? 'UNLINKED' : 'LINKED', link: null, retired: null, replayed: input.commandId === 'seen-before-1' };
    }),
    listCrmAccountingProviderRecords: record('book', () => ({ kind: 'CUSTOMER', failure: null, records: [], page: 1, nextPage: null, lastPage: 1 })),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as connections from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/route';
import * as connection from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/[connectionId]/route';
import * as check from '@/app/api/t/[tenantSlug]/admin/crm/accounting-connections/[connectionId]/capability-check/route';
import * as financeList from '@/app/api/t/[tenantSlug]/crm/finance/accounting/route';
import * as links from '@/app/api/t/[tenantSlug]/crm/finance/accounting/[connectionId]/links/route';
import * as book from '@/app/api/t/[tenantSlug]/crm/finance/accounting/[connectionId]/provider-records/route';

function ctx(over: Record<string, boolean> = {}) {
    const base = getPermissionsForRole('ADMIN');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, finance_review: true, ...over } },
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
const one = { params: Promise.resolve({ tenantSlug: 'acme', connectionId: 'conn-1' }) };

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the connection routes', () => {
    const base = '/api/t/acme/admin/crm/accounting-connections';

    it('ask crm.finance_review before any usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: false }));
        expect((await connections.GET(json(base, 'GET'), slug)).status).toBe(403);
        expect((await connections.POST(json(base, 'POST', { provider: 'FIXTURE', connectionLabel: 'Books' }), slug)).status).toBe(403);
        expect((await connection.GET(json(`${base}/conn-1`, 'GET'), one)).status).toBe(403);
        expect((await connection.PATCH(json(`${base}/conn-1`, 'PATCH', { expectedVersion: 1 }), one)).status).toBe(403);
        expect((await check.POST(json(`${base}/conn-1/capability-check`, 'POST', { expectedVersion: 1 }), one)).status).toBe(403);
        expect((await financeList.GET(json('/api/t/acme/crm/finance/accounting', 'GET'), slug)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('list, read and create, refusing a credential or a result in the body', async () => {
        expect((await connections.GET(json(`${base}?includeDisabled=true&x=1`, 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'list', args: [expect.anything(), { includeDisabled: true }] });
        expect((await connections.GET(json(`${base}?includeDisabled=yes`, 'GET'), slug)).status).toBe(400);
        const created = await connections.POST(json(base, 'POST', { provider: 'FIXTURE', connectionLabel: 'Books' }), slug);
        expect(created.status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'create', args: [expect.anything(), { provider: 'FIXTURE', connectionLabel: 'Books' }] });
        for (const body of [
            { provider: 'OTHER', connectionLabel: 'Books' },
            { provider: 'NULA', connectionLabel: 'Books', apiKey: 'secret' },
            { provider: 'NULA', connectionLabel: 'Books', baseUrl: 'https://example.test' },
            { provider: 'FIXTURE', connectionLabel: 'Books', writesEnabled: true },
            { provider: 'FIXTURE', connectionLabel: 'Books', tenantId: 'tenant-B' },
        ]) {
            expect((await connections.POST(json(base, 'POST', body), slug)).status).toBe(400);
        }
        expect((await connection.GET(json(`${base}/conn-1`, 'GET'), one)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'get', args: [expect.anything(), 'conn-1'] });
        expect((await financeList.GET(json('/api/t/acme/crm/finance/accounting', 'GET'), slug)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'list', args: [expect.anything(), { includeDisabled: false }] });
    });

    it('change a connection or check it, naming the version read', async () => {
        const res = await connection.PATCH(json(`${base}/conn-1`, 'PATCH', { expectedVersion: 3, writesEnabled: true }), one);
        expect(res.status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'update', args: [expect.anything(), 'conn-1', { expectedVersion: 3, writesEnabled: true }] });
        for (const body of [{}, { expectedVersion: 0 }, { expectedVersion: 1, capabilityOutcome: 'PASSED' }, { expectedVersion: 1, provider: 'NULA' }]) {
            expect((await connection.PATCH(json(`${base}/conn-1`, 'PATCH', body), one)).status).toBe(400);
        }
        expect((await check.POST(json(`${base}/conn-1/capability-check`, 'POST', { expectedVersion: 4 }), one)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'check', args: [expect.anything(), 'conn-1', { expectedVersion: 4 }] });
        expect((await check.POST(json(`${base}/conn-1/capability-check`, 'POST', { expectedVersion: 4, results: [] }), one)).status).toBe(400);
        expect(calls).toHaveLength(2);
    });
});

describe('the link routes', () => {
    const base = '/api/t/acme/crm/finance/accounting/conn-1';

    it('ask crm.finance_review before any usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: false }));
        expect((await links.GET(json(`${base}/links?kind=CUSTOMER`, 'GET'), one)).status).toBe(403);
        expect((await links.POST(json(`${base}/links`, 'POST', { kind: 'CUSTOMER', localId: 'a', externalId: '1', expectedLinkId: null, commandId: 'command-1' }), one)).status).toBe(403);
        expect((await book.GET(json(`${base}/provider-records?kind=CUSTOMER`, 'GET'), one)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('list links and the book’s records by kind', async () => {
        expect((await links.GET(json(`${base}/links?kind=ITEM&includeRetired=true&limit=5`, 'GET'), one)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'links', args: [expect.anything(), 'conn-1', { kind: 'ITEM', includeRetired: true, limit: 5 }] });
        expect((await links.GET(json(`${base}/links`, 'GET'), one)).status).toBe(400);
        expect((await book.GET(json(`${base}/provider-records?kind=CUSTOMER&page=2`, 'GET'), one)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'book', args: [expect.anything(), 'conn-1', { kind: 'CUSTOMER', page: 2 }] });
        expect((await book.GET(json(`${base}/provider-records?kind=VENDOR`, 'GET'), one)).status).toBe(400);
    });

    it('link with the command from the body or the header, 201 then 200 for a replay', async () => {
        const url = `${base}/links`;
        const first = await links.POST(json(url, 'POST', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1001', expectedLinkId: null, commandId: 'command-1' }), one);
        expect(first.status).toBe(201);
        expect(calls[0]).toMatchObject({
            fn: 'link',
            args: [expect.anything(), 'conn-1', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1001', expectedLinkId: null, commandId: 'command-1' }],
        });
        const replay = await links.POST(json(url, 'POST', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1001', expectedLinkId: null }, { 'idempotency-key': 'seen-before-1' }), one);
        expect(replay.status).toBe(200);
        const unlink = await links.POST(json(url, 'POST', { kind: 'ITEM', localId: 'prod-1', externalId: null, expectedLinkId: 'link-1', commandId: 'command-2' }), one);
        expect(unlink.status).toBe(201);
        expect((await links.POST(json(url, 'POST', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1', expectedLinkId: null }), one)).status).toBe(400);
        for (const extra of [{ linkBasis: 'PROVIDER_CHECKED' }, { state: 'EFFECTIVE' }, { tenantId: 'tenant-B' }, { connectionId: 'conn-2' }]) {
            expect((await links.POST(json(url, 'POST', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1', expectedLinkId: null, commandId: 'command-3', ...extra }), one)).status).toBe(400);
        }
        expect((await links.POST(json(url, 'POST', { kind: 'CUSTOMER', localId: 'acct-1', externalId: '1', commandId: 'command-4' }), one)).status).toBe(400);
        expect(calls).toHaveLength(3);
    });
});

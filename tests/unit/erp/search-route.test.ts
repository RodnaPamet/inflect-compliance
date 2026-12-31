/**
 * The route the command palette asks for ERP (#6957): either desk's key opens
 * it, neither is a 403 before the usecase runs, and the text arrives parsed.
 * What it finds is proved against the database in
 * `tests/integration/erp-search.test.ts`.
 */
import { strictMock } from '../../helpers/strict-mock';

const mockCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({ getTenantCtx: () => mockCtx() }));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);
const mockSearch = jest.fn(async (..._args: unknown[]) => ({ hits: [], meta: {} }));
jest.mock('@/app-layer/usecases/erp/search', () => ({ quickSearchErp: (...args: unknown[]) => mockSearch(...args) }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/t/[tenantSlug]/erp/search/quick/route';
import { getPermissionsForRole } from '@/lib/permissions';

function ask(stockroom: boolean, books: boolean, q = '%D0%BA%D0%B0%D1%81%D0%B0') {
    const base = getPermissionsForRole('EDITOR');
    mockCtx.mockResolvedValue({
        requestId: 'req-1', userId: 'user-1', tenantId: 'tenant-A', tenantSlug: 'acme', role: 'EDITOR', heldModules: ['ERP'],
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        appPermissions: { ...base, erp_inventory: { ...base.erp_inventory, view: stockroom }, erp_accounting: { ...base.erp_accounting, view: books } },
    });
    return GET(new NextRequest(`http://localhost/api/t/acme/erp/search/quick?q=${q}`), { params: Promise.resolve({ tenantSlug: 'acme' }) });
}

beforeEach(() => mockSearch.mockClear());

it.each([[true, false], [false, true], [true, true]])('opens for a reader of a desk (stockroom %s, books %s)', async (stockroom, books) => {
    const res = await ask(stockroom, books);
    expect([res.status, await res.json()]).toEqual([200, { hits: [], meta: {} }]);
    expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-A' }), 'каса');
});

it('refuses a reader of neither desk before the usecase, and a text too long to be one', async () => {
    expect((await ask(false, false)).status).toBe(403);
    expect((await ask(true, true, 'a'.repeat(201))).status).toBe(400);
    expect(mockSearch).not.toHaveBeenCalled();
});

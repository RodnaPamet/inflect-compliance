/**
 * The lost-invoice recovery route (Inflect Business, P13 follow-up): it asks
 * `crm.finance_review` before the usecase, takes the command id from the body
 * or the header, answers 201 for a new record and 200 for a replay, and
 * refuses a body stating figures, an outcome or a workspace. What the usecase
 * does is proved against the database in
 * `tests/integration/crm-invoice-recovery.test.ts`.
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
jest.mock('@/app-layer/usecases/crm/invoice-recovery', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/invoice-recovery'),
    listCrmLostBookInvoices: jest.fn(async (...args: unknown[]) => {
        calls.push({ fn: 'list', args });
        return { held: false, invoices: [], truncated: false, unreadBooks: [] };
    }),
    recoverCrmLostBookInvoice: jest.fn(async (...args: unknown[]) => {
        calls.push({ fn: 'recover', args });
        return { replayed: (args[1] as { commandId: string }).commandId === 'seen-before-1' };
    }),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import { GET, POST } from '@/app/api/t/[tenantSlug]/crm/finance/book-recoveries/route';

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
const PATH = 'http://localhost/api/t/acme/crm/finance/book-recoveries';
const args = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const post = (body: unknown, headers: Record<string, string> = {}) =>
    POST(new NextRequest(PATH, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), args);
const BODY = { connectionId: 'conn-1', intentId: 'intent-1', expectedVersion: 2, externalReference: '4711' };

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
});

it('refuses a CRM user without crm.finance_review before the usecase', async () => {
    getTenantCtxMock.mockResolvedValue(ctx());
    expect((await GET(new NextRequest(PATH), args)).status).toBe(403);
    expect((await post({ ...BODY, commandId: 'command-1' })).status).toBe(403);
    expect(calls).toEqual([]);
});

it('lists, and records: 201, 200 for a replay, 400 without a command id', async () => {
    expect((await GET(new NextRequest(PATH), args)).status).toBe(200);
    expect((await post({ ...BODY, commandId: 'command-1' })).status).toBe(201);
    expect(calls[1]).toMatchObject({ fn: 'recover', args: [expect.anything(), { ...BODY, commandId: 'command-1' }] });
    expect((await post(BODY, { 'idempotency-key': 'seen-before-1' })).status).toBe(200);
    expect((await post(BODY)).status).toBe(400);
    expect(calls).toHaveLength(3);
});

it('takes no figures, outcome, tag list or workspace from the body', async () => {
    for (const extra of [{ grossMinor: 480_000 }, { currency: 'EUR' }, { outcomeCode: 'RECOVERED_FROM_BOOK' }, { tenantId: 'tenant-B' }, { startedByUserId: 'u' }]) {
        expect((await post({ ...BODY, commandId: 'command-2', ...extra })).status).toBe(400);
    }
    expect((await post({ ...BODY, expectedVersion: 0, commandId: 'command-2' })).status).toBe(400);
    expect(calls).toEqual([]);
});

/**
 * The invoice status routes (Inflect Business P07.3b): each asks
 * `crm.finance_review` before the usecase, takes the command id from the body
 * or the header, answers 201 only for a new record (200 for a replay, and for
 * a book that could not be read or answered another amount, where nothing is
 * recorded), and refuses a body naming an amount, a status, an issuer, a link
 * or a workspace. What the usecases do is proved against the database in
 * `tests/integration/crm-invoice-status.test.ts`.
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
let refreshOutcome = 'RECORDED';
jest.mock('@/app-layer/usecases/crm/invoice-status', () => {
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    const replayed = (args: unknown[]) => (args[2] as { commandId: string }).commandId === 'seen-before-1';
    return {
        ...jest.requireActual('@/app-layer/usecases/crm/invoice-status'),
        refreshCrmInvoiceBalance: record('refresh', (args) => ({ outcome: refreshOutcome, replayed: replayed(args) })),
        recordCrmInvoiceBalanceCheck: record('check', (args) => ({ outcome: 'RECORDED', replayed: replayed(args) })),
        recordCrmInvoiceFact: record('fact', (args) => ({ fact: { id: 'f1' }, replayed: replayed(args) })),
    };
});

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as refreshRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/balance/refresh/route';
import * as checksRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/balance/checks/route';
import * as factsRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/facts/route';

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
const json = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
        method: 'POST',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...headers },
    });
const intent = { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'intent-1' }) };
const REFRESH = '/api/t/acme/crm/finance/intents/intent-1/balance/refresh';
const CHECKS = '/api/t/acme/crm/finance/intents/intent-1/balance/checks';
const FACTS = '/api/t/acme/crm/finance/intents/intent-1/facts';
const CHECK = { unpaid: '3000.00', sourceTimestamp: '2026-12-14T10:00:00Z' };
const FACT = { kind: 'DELIVERED', code: 'EMAIL', occurredAt: '2026-12-14T09:00:00Z' };

beforeEach(() => {
    calls.length = 0;
    refreshOutcome = 'RECORDED';
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
});

it('every route refuses a CRM user without crm.finance_review before the usecase', async () => {
    getTenantCtxMock.mockResolvedValue(ctx());
    const refused = [
        await refreshRoute.POST(json(REFRESH, { commandId: 'command-1' }), intent),
        await checksRoute.POST(json(CHECKS, { ...CHECK, commandId: 'command-1' }), intent),
        await factsRoute.POST(json(FACTS, { ...FACT, commandId: 'command-1' }), intent),
    ];
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
    expect(calls).toEqual([]);
});

it('refreshes with the command from the body or the header: 201 when recorded, 200 otherwise', async () => {
    expect((await refreshRoute.POST(json(REFRESH, { commandId: 'command-1' }), intent)).status).toBe(201);
    expect(calls[0]).toMatchObject({ fn: 'refresh', args: [expect.anything(), 'intent-1', { commandId: 'command-1' }] });
    expect((await refreshRoute.POST(json(REFRESH, {}, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
    refreshOutcome = 'UNREADABLE';
    expect((await refreshRoute.POST(json(REFRESH, { commandId: 'command-2' }), intent)).status).toBe(200);
    refreshOutcome = 'MISMATCH';
    expect((await refreshRoute.POST(json(REFRESH, { commandId: 'command-3' }), intent)).status).toBe(200);
    expect((await refreshRoute.POST(json(REFRESH, {}), intent)).status).toBe(400);
    for (const extra of [{ unpaidMinor: 0 }, { connectionId: 'conn-2' }, { invoiceId: '42' }, { tenantId: 'tenant-B' }]) {
        expect((await refreshRoute.POST(json(REFRESH, { commandId: 'command-4', ...extra }), intent)).status).toBe(400);
    }
    expect(calls).toHaveLength(4);
});

it('records a check: 201, 200 for a replay, and never an amount, a source or a link', async () => {
    expect((await checksRoute.POST(json(CHECKS, { ...CHECK, commandId: 'command-1' }), intent)).status).toBe(201);
    expect(calls[0]).toMatchObject({ fn: 'check', args: [expect.anything(), 'intent-1', { ...CHECK, commandId: 'command-1' }] });
    expect((await checksRoute.POST(json(CHECKS, CHECK, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
    expect((await checksRoute.POST(json(CHECKS, CHECK), intent)).status).toBe(400);
    for (const extra of [
        { amount: '4800.00' },
        { amountMinor: 480000 },
        { observationSource: 'CONNECTION_READ' },
        { linkId: 'link-1' },
        { correctionCode: 'TYPO', correctsObservationId: 'o1' },
        { currency: 'USD' },
    ]) {
        expect((await checksRoute.POST(json(CHECKS, { ...CHECK, commandId: 'command-2', ...extra }), intent)).status).toBe(400);
    }
    expect(calls).toHaveLength(2);
});

it('records a fact: 201, 200 for a replay, and never a status or a link', async () => {
    expect((await factsRoute.POST(json(FACTS, { ...FACT, commandId: 'command-1' }), intent)).status).toBe(201);
    expect(calls[0]).toMatchObject({ fn: 'fact', args: [expect.anything(), 'intent-1', { ...FACT, commandId: 'command-1' }] });
    expect((await factsRoute.POST(json(FACTS, FACT, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
    expect((await factsRoute.POST(json(FACTS, FACT), intent)).status).toBe(400);
    for (const extra of [{ kind: 'PAID' }, { status: 'PAID' }, { linkId: 'link-1' }, { recordedByUserId: 'user-2' }, { tenantId: 'tenant-B' }]) {
        expect((await factsRoute.POST(json(FACTS, { ...FACT, commandId: 'command-2', ...extra }), intent)).status).toBe(400);
    }
    expect(calls).toHaveLength(2);
});

/**
 * The routes for payees, payment limits and amounts to pay (Inflect Business
 * P21): the real handlers against the real database. A person's requests carry
 * the context the session gives them; an API key, whatever its scopes, never
 * holds the treasury key; a body with anything unnamed in it is refused.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { cmd } from '../helpers/erp-bank-fixture';
import { BIC, callRoute, IBAN_ONE, paymentBook, paymentMasterTables, type PaymentBook } from '../helpers/erp-payment-master-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import * as payeesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payees/route';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payment-accounts/route';
import * as limitsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payment-limits/route';
import * as obligationsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payment-obligations/route';
import * as payeeRoute from '@/app/api/t/[tenantSlug]/erp/payees/[payeeId]/route';
import * as payeeDecisionRoute from '@/app/api/t/[tenantSlug]/erp/payees/[payeeId]/decision/route';
import * as payeeRetireRoute from '@/app/api/t/[tenantSlug]/erp/payees/[payeeId]/retire/route';
import * as limitRoute from '@/app/api/t/[tenantSlug]/erp/payment-limits/[limitId]/route';
import * as limitDecisionRoute from '@/app/api/t/[tenantSlug]/erp/payment-limits/[limitId]/decision/route';
import * as limitWithdrawRoute from '@/app/api/t/[tenantSlug]/erp/payment-limits/[limitId]/withdraw/route';
import * as obligationRoute from '@/app/api/t/[tenantSlug]/erp/payment-obligations/[obligationId]/route';
import * as obligationDecisionRoute from '@/app/api/t/[tenantSlug]/erp/payment-obligations/[obligationId]/decision/route';
import * as obligationWithdrawRoute from '@/app/api/t/[tenantSlug]/erp/payment-obligations/[obligationId]/withdraw/route';

// A session is a cookie the edge has checked; here it is the context it gives.
const mockSession = { ctx: null as RequestContext | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return { ...actual, getTenantCtx: (...args: unknown[]) => (mockSession.ctx ? Promise.resolve(mockSession.ctx) : actual.getTenantCtx(...args)) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erprte');
let b: PaymentBook;
let key = '';

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: w.user.owner } });
    key = plaintext;
});
afterAll(async () => {
    await w.tearDown([(q) => prisma.tenantApiKey.deleteMany(q), ...paymentMasterTables(prisma)]);
    await prisma.$disconnect();
});

async function as(person: 'clerk' | 'owner' | 'reader', handler: unknown, method: string, url: string, params: Record<string, string>, body?: unknown) {
    mockSession.ctx = await w.ctxOf(w.T1, person);
    try {
        return await callRoute(handler, method, w.T1, url, params, { body });
    } finally {
        mockSession.ctx = null;
    }
}
const book = () => ({ bookId: b.bookId });
type Made = { id: string; version: number };

test('a payee, a limit and an amount go through their routes, each decided by a second person', async () => {
    const entered = await as('clerk', payeesRoute.POST, 'POST', 'erp/books/x/payees', book(), { payeeKind: 'TAX_AUTHORITY', legalName: 'Tax office', iban: IBAN_ONE, bic: BIC, commandId: cmd() });
    expect(entered.status).toBe(200);
    const payee = entered.json?.payee as Made;
    expect(await as('owner', payeeDecisionRoute.POST, 'POST', 'erp/payees/x/decision', { payeeId: payee.id }, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Site' }))
        .toMatchObject({ status: 200, json: { payee: { status: 'VERIFIED' } } });
    expect(await as('clerk', payeeRoute.GET, 'GET', 'erp/payees/x', { payeeId: payee.id })).toMatchObject({ status: 200, json: { iban: IBAN_ONE } });
    expect(await as('clerk', payeesRoute.GET, 'GET', 'erp/books/x/payees?status=VERIFIED&limit=5', book())).toMatchObject({ status: 200, json: { items: [{ id: payee.id }], nextCursor: null } });

    const limit = (await as('clerk', limitsRoute.POST, 'POST', 'erp/books/x/payment-limits', book(), {
        bankAccountId: b.bankAccountId, debtorBic: BIC, instructionMax: '100.00', batchMax: '200.00', dayMax: '300.00', approvalDays: 2, commandId: cmd(),
    })).json?.limit as Made;
    expect(await as('owner', limitDecisionRoute.POST, 'POST', 'erp/payment-limits/x/decision', { limitId: limit.id }, { expectedVersion: 1, decision: 'IN_FORCE' })).toMatchObject({ status: 200 });
    expect(await as('clerk', limitRoute.GET, 'GET', 'erp/payment-limits/x', { limitId: limit.id })).toMatchObject({ json: { status: 'IN_FORCE', secondApproverFrom: null } });
    expect(await as('clerk', limitsRoute.GET, 'GET', 'erp/books/x/payment-limits', book())).toMatchObject({ json: { items: [{ id: limit.id }] } });

    const obligation = (await as('clerk', obligationsRoute.POST, 'POST', 'erp/books/x/payment-obligations', book(), {
        obligationKind: 'TAX', sourceKey: 'VAT/2026-01', sourceRevision: 1, label: 'VAT', payeeId: payee.id, ledgerAccountId: b.taxAccountId, amount: '50.00', currency: 'EUR', dueDay: '2026-02-14', commandId: cmd(),
    })).json?.obligation as Made;
    expect(await as('owner', obligationDecisionRoute.POST, 'POST', 'erp/payment-obligations/x/decision', { obligationId: obligation.id }, { expectedVersion: 1, decision: 'APPROVE' })).toMatchObject({ status: 200 });
    expect(await as('clerk', obligationsRoute.GET, 'GET', 'erp/books/x/payment-obligations?obligationKind=TAX', book())).toMatchObject({ json: { items: [{ id: obligation.id, remaining: '50.00' }] } });
    expect(await as('clerk', obligationWithdrawRoute.POST, 'POST', 'erp/payment-obligations/x/withdraw', { obligationId: obligation.id }, { expectedVersion: 2 })).toMatchObject({ status: 200 });
    expect(await as('clerk', obligationRoute.GET, 'GET', 'erp/payment-obligations/x', { obligationId: obligation.id })).toMatchObject({ json: { status: 'WITHDRAWN' } });
    expect(await as('clerk', payeeRetireRoute.POST, 'POST', 'erp/payees/x/retire', { payeeId: payee.id }, { expectedVersion: 2, retireCode: 'NO_LONGER_PAID' })).toMatchObject({ status: 200, json: { payee: { status: 'RETIRED' } } });
});

test('the accounts to pay from, and a proposal taken back, through their routes', async () => {
    const read = await as('clerk', accountsRoute.GET, 'GET', 'erp/books/x/payment-accounts', book());
    expect(read).toMatchObject({ status: 200, json: { bookId: b.bookId } });
    expect((read.json?.items as { id: string }[]).map((a) => a.id)).toContain(b.bankAccountId);
    const limit = (await as('clerk', limitsRoute.POST, 'POST', 'erp/books/x/payment-limits', book(), {
        bankAccountId: b.usdAccountId, debtorBic: BIC, instructionMax: '100.00', batchMax: '200.00', dayMax: '300.00', approvalDays: 2, commandId: cmd(),
    })).json?.limit as Made;
    const back = (person: 'clerk' | 'owner' | 'reader', body: unknown) => as(person, limitWithdrawRoute.POST, 'POST', 'erp/payment-limits/x/withdraw', { limitId: limit.id }, body);
    expect((await back('clerk', { expectedVersion: 1, reason: 'typo' })).status).toBe(400);
    expect((await back('reader', { expectedVersion: 1 })).status).toBe(403);
    expect(await back('owner', { expectedVersion: 1 })).toMatchObject({ status: 403, json: { error: { details: { reason: 'ERP_PAYMENT_LIMIT_NOT_PROPOSER' } } } });
    expect(await back('clerk', { expectedVersion: 1 })).toMatchObject({ status: 200, json: { limit: { status: 'WITHDRAWN', withdrawnByUserId: w.user.clerk } } });
    expect(await as('clerk', limitsRoute.GET, 'GET', 'erp/books/x/payment-limits?status=WITHDRAWN', book())).toMatchObject({ status: 200, json: { items: [{ id: limit.id }] } });
});

test('a body or a query with anything unnamed in it is refused, and nothing is written', async () => {
    const before = await prisma.erpPayee.count({ where: { tenantId: w.T1 } });
    const body = { payeeKind: 'OTHER', legalName: 'Landlord', iban: IBAN_ONE, bic: BIC, commandId: cmd() };
    expect((await as('clerk', payeesRoute.POST, 'POST', 'erp/books/x/payees', book(), { ...body, payeeStatus: 'VERIFIED' })).status).toBe(400);
    expect((await as('clerk', payeesRoute.POST, 'POST', 'erp/books/x/payees', book(), { ...body, tenantId: w.T2 })).status).toBe(400);
    expect((await as('clerk', payeesRoute.GET, 'GET', 'erp/books/x/payees?tenantId=x', book())).status).toBe(400);
    expect((await as('owner', limitDecisionRoute.POST, 'POST', 'erp/payment-limits/x/decision', { limitId: 'x' }, { expectedVersion: 1, decision: 'SUPERSEDED' })).status).toBe(400);
    expect((await as('clerk', obligationsRoute.POST, 'POST', 'erp/books/x/payment-obligations', book(), { amount: 50 })).status).toBe(400);
    expect(await prisma.erpPayee.count({ where: { tenantId: w.T1 } })).toBe(before);
});

test('a member without the treasury key, and an API key with every scope, are refused at the route', async () => {
    const all: [unknown, string, Record<string, string>][] = [
        [payeesRoute.GET, 'erp/books/x/payees', book()], [accountsRoute.GET, 'erp/books/x/payment-accounts', book()], [limitsRoute.GET, 'erp/books/x/payment-limits', book()], [obligationsRoute.GET, 'erp/books/x/payment-obligations', book()],
        [payeeRoute.GET, 'erp/payees/x', { payeeId: 'x' }], [limitRoute.GET, 'erp/payment-limits/x', { limitId: 'x' }], [obligationRoute.GET, 'erp/payment-obligations/x', { obligationId: 'x' }],
    ];
    for (const [handler, url, params] of all) {
        expect((await as('reader', handler, 'GET', url, params)).status).toBe(403);
        expect((await callRoute(handler, 'GET', w.T1, url, params, { key })).status).toBe(403);
    }
    expect((await callRoute(payeesRoute.POST, 'POST', w.T1, 'erp/books/x/payees', book(), { key, body: {} })).status).toBe(403);
});

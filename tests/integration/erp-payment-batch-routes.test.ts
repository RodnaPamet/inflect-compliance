/**
 * The routes for payment batches and what they may pay (Inflect Business
 * P21.2): the real handlers against the real database. A salary batch is read
 * and moved only by somebody who may read payroll; an API key, whatever its
 * scopes, never holds the treasury key; a body with anything unnamed in it is
 * refused.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd } from '../helpers/erp-bank-fixture';
import { BIC, callRoute, IBAN_ONE, IBAN_TWO, paymentBook, paymentMasterTables, type PaymentBook } from '../helpers/erp-payment-master-fixture';
import { payDay } from '../helpers/erp-payment-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { decideErpPaymentLimit, proposeErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { decideErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import * as payablesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payable-items/route';
import * as batchesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payment-batches/route';
import * as batchRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/route';
import * as editRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/edit/route';
import * as submitRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/submit/route';
import * as decisionRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/decision/route';
import * as cancelRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/cancel/route';

// A session is a cookie the edge has checked; here it is the context it gives.
const mockSession = { ctx: null as RequestContext | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return { ...actual, getTenantCtx: (...args: unknown[]) => (mockSession.ctx ? Promise.resolve(mockSession.ctx) : actual.getTenantCtx(...args)) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erppr');
let b: PaymentBook;
let key = '';
let n = 0;
const payee = { tax: '', employee: '' };

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
    const [clerk, owner] = [await w.ctxOf(w.T1, 'clerk'), await w.ctxOf(w.T1, 'owner')];
    const verified = async (payeeKind: 'TAX_AUTHORITY' | 'EMPLOYEE', legalName: string, iban: string) => {
        const { payee: p } = await createErpPayee(clerk, b.bookId, { payeeKind, legalName, iban, bic: BIC, commandId: cmd() });
        await decideErpPayee(owner, p.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Register' });
        return p.id;
    };
    payee.tax = await verified('TAX_AUTHORITY', 'Tax office', IBAN_ONE);
    payee.employee = await verified('EMPLOYEE', 'Ivan Petrov', IBAN_TWO);
    const { limit } = await proposeErpPaymentLimit(clerk, b.bookId, { bankAccountId: b.bankAccountId, debtorBic: BIC, instructionMax: '5000.00', batchMax: '9000.00', dayMax: '9000.00', approvalDays: 3, commandId: cmd() });
    await decideErpPaymentLimit(owner, limit.id, { expectedVersion: 1, decision: 'IN_FORCE' });
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: w.user.owner } });
    key = plaintext;
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.taskLink.deleteMany(q), (q) => prisma.task.deleteMany(q), (q) => prisma.erpPaymentApproval.deleteMany(q),
        (q) => prisma.tenantApiKey.deleteMany(q), ...paymentMasterTables(prisma),
    ]);
    await prisma.$disconnect();
});

type Person = 'clerk' | 'owner' | 'controller' | 'reader';
async function as(person: Person, handler: unknown, method: string, url: string, params: Record<string, string>, body?: unknown) {
    mockSession.ctx = await w.ctxOf(w.T1, person);
    try {
        return await callRoute(handler, method, w.T1, url, params, { body });
    } finally {
        mockSession.ctx = null;
    }
}
const book = () => ({ bookId: b.bookId });
const reason = (r: { json: Record<string, unknown> | null }) => (r.json?.error as { details?: { reason?: string } } | undefined)?.details?.reason;
type Made = { id: string; version: number; contentHash: string | null; lines: { id: string }[] };

async function owed(obligationKind: 'TAX' | 'PAYROLL', amount: string): Promise<string> {
    const salary = obligationKind === 'PAYROLL';
    const { obligation } = await createErpPaymentObligation(await w.ctxOf(w.T1, 'clerk'), b.bookId, {
        obligationKind, sourceKey: `SRC/${++n}`, sourceRevision: 1, label: salary ? 'Salary Ivan Petrov' : 'VAT', payeeId: salary ? payee.employee : payee.tax,
        ledgerAccountId: salary ? b.salaryAccountId : b.taxAccountId, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    });
    await decideErpPaymentObligation(await w.ctxOf(w.T1, 'owner'), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    return obligation.id;
}
const bodyOf = (batchKind: 'TAX' | 'PAYROLL', obligationId: string, amount: string) => ({
    batchKind, bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(),
    lines: [{ obligationId, payeeId: batchKind === 'TAX' ? payee.tax : payee.employee, amount, remittance: 'Payment' }],
});

test('a tax payment goes from what may be paid to approved through its routes', async () => {
    const id = await owed('TAX', '300.00');
    const listed = await as('clerk', payablesRoute.GET, 'GET', 'erp/books/x/payable-items?kind=TAX&currency=EUR&limit=50', book());
    expect(listed).toMatchObject({ status: 200, json: { items: [{ itemId: id, itemKind: 'OBLIGATION', due: '300.00', remaining: '300.00', payees: [{ id: payee.tax }] }], nextCursor: null } });
    const body = bodyOf('TAX', id, '300.00');
    const made = await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), body);
    expect(made).toMatchObject({ status: 200, json: { replayed: false, batch: { status: 'PREPARED', kind: 'TAX', total: '300.00' } } });
    expect(await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), body)).toMatchObject({ status: 200, json: { replayed: true } });
    const batch = made.json?.batch as Made;
    const params = { batchId: batch.id };
    expect(await as('clerk', editRoute.POST, 'POST', 'erp/payment-batches/x/edit', params, { expectedVersion: 1, lines: [{ ...body.lines[0], amount: '200.00' }] }))
        .toMatchObject({ status: 200, json: { batch: { version: 2, total: '200.00' } } });
    const sent = await as('clerk', submitRoute.POST, 'POST', 'erp/payment-batches/x/submit', params, { expectedVersion: 2, approverUserId: w.user.owner });
    expect(sent).toMatchObject({ status: 200, json: { batch: { status: 'SUBMITTED', version: 3 } } });
    const contentHash = (sent.json?.batch as Made).contentHash;
    const ask = { expectedVersion: 3, decision: 'APPROVE', contentHash };
    expect((await as('clerk', decisionRoute.POST, 'POST', 'erp/payment-batches/x/decision', params, ask)).status).toBe(403);
    expect(await as('owner', decisionRoute.POST, 'POST', 'erp/payment-batches/x/decision', params, ask)).toMatchObject({ status: 200, json: { batch: { status: 'APPROVED', version: 4 } } });
    expect(await as('controller', batchRoute.GET, 'GET', 'erp/payment-batches/x', params)).toMatchObject({ status: 200, json: { status: 'APPROVED', contentHash, lines: [{ amount: '200.00' }] } });
    expect(await as('clerk', batchesRoute.GET, 'GET', 'erp/books/x/payment-batches?status=APPROVED&kind=TAX', book())).toMatchObject({ status: 200, json: { items: [{ id: batch.id }] } });
    const stale = await as('clerk', cancelRoute.POST, 'POST', 'erp/payment-batches/x/cancel', params, { expectedVersion: 3, cancelCode: 'NOT_NEEDED' });
    expect([stale.status, reason(stale)]).toEqual([409, 'ERP_STALE_VERSION']);
    expect(await as('clerk', cancelRoute.POST, 'POST', 'erp/payment-batches/x/cancel', params, { expectedVersion: 4, cancelCode: 'NOT_NEEDED' })).toMatchObject({ status: 200, json: { batch: { status: 'CANCELLED' } } });
});

test('a salary batch shows no line, name or hash to somebody without the payroll key, who moves nothing of it', async () => {
    const id = await owed('PAYROLL', '2100.50');
    const made = await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), bodyOf('PAYROLL', id, '2100.50'));
    const params = { batchId: (made.json?.batch as Made).id };
    const sent = await as('clerk', submitRoute.POST, 'POST', 'erp/payment-batches/x/submit', params, { expectedVersion: 1 });
    const batch = sent.json?.batch as Made;
    expect(batch.lines).toHaveLength(1);
    const seen = await as('controller', batchRoute.GET, 'GET', 'erp/payment-batches/x', params);
    expect(seen).toMatchObject({ status: 200, json: { total: '2100.50', lines: null, linesWithheld: true, contentHash: null, can: { edit: false, approve: false, return: false } } });
    expect(JSON.stringify(seen.json)).not.toMatch(/Petrov|Salary/);
    const tries: [unknown, string, Record<string, unknown>][] = [
        [decisionRoute.POST, 'decision', { expectedVersion: 2, decision: 'APPROVE', contentHash: batch.contentHash }],
        [cancelRoute.POST, 'cancel', { expectedVersion: 2, cancelCode: 'NOT_NEEDED' }],
        [editRoute.POST, 'edit', { expectedVersion: 2, lines: bodyOf('PAYROLL', id, '1.00').lines }],
    ];
    for (const [handler, act, body] of tries) {
        const r = await as('controller', handler, 'POST', `erp/payment-batches/x/${act}`, params, body);
        expect([act, r.status, reason(r)]).toEqual([act, 403, 'ERP_PAYROLL_VIEW_REQUIRED']);
        expect(JSON.stringify(r.json)).not.toMatch(/Petrov|2100/);
    }
    expect((await as('controller', payablesRoute.GET, 'GET', 'erp/books/x/payable-items?kind=PAYROLL&currency=EUR', book())).status).toBe(403);
    expect((await as('controller', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), bodyOf('PAYROLL', id, '1.00'))).status).toBe(403);
    // Named as the approver, she is refused too: she could not decide it.
    const spare = await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), bodyOf('PAYROLL', await owed('PAYROLL', '10.00'), '10.00'));
    const named = await as('clerk', submitRoute.POST, 'POST', 'erp/payment-batches/x/submit', { batchId: (spare.json?.batch as Made).id }, { expectedVersion: 1, approverUserId: w.user.controller });
    expect([named.status, reason(named)]).toEqual([409, 'ERP_PAYMENT_APPROVER_INVALID']);
    expect(await reasonOf(decideErpPaymentBatch(await w.ctxOf(w.T1, 'owner'), batch.id, { expectedVersion: 2, decision: 'APPROVE', contentHash: batch.contentHash as string }))).toBe('resolved');
});

test('a body or a query with anything unnamed, an amount as a number or a malformed hash is a 400', async () => {
    const id = await owed('TAX', '5.00');
    const body = bodyOf('TAX', id, '5.00');
    for (const bad of [{ ...body, tenantId: w.T2 }, { ...body, lines: [{ ...body.lines[0], amount: 5 }] }, { ...body, lines: [{ ...body.lines[0], payeeAccountNumber: IBAN_ONE }] }, { ...body, lines: [] }]) {
        expect((await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), bad)).status).toBe(400);
    }
    const params = { batchId: 'x' };
    expect((await as('owner', decisionRoute.POST, 'POST', 'erp/payment-batches/x/decision', params, { expectedVersion: 1, decision: 'APPROVE', contentHash: 'abc' })).status).toBe(400);
    expect((await as('clerk', submitRoute.POST, 'POST', 'erp/payment-batches/x/submit', params, { expectedVersion: 1, force: true })).status).toBe(400);
    expect((await as('clerk', cancelRoute.POST, 'POST', 'erp/payment-batches/x/cancel', params, { expectedVersion: 1, cancelCode: 'BORED' })).status).toBe(400);
    expect((await as('clerk', payablesRoute.GET, 'GET', 'erp/books/x/payable-items?kind=TAX', book())).status).toBe(400);
    expect((await as('clerk', batchesRoute.GET, 'GET', 'erp/books/x/payment-batches?all=1', book())).status).toBe(400);
});

test('a reader without the treasury key, an API key and another workspace get nothing', async () => {
    const made = await as('clerk', batchesRoute.POST, 'POST', 'erp/books/x/payment-batches', book(), bodyOf('TAX', await owed('TAX', '7.00'), '7.00'));
    const params = { batchId: (made.json?.batch as Made).id };
    expect((await as('reader', batchRoute.GET, 'GET', 'erp/payment-batches/x', params)).status).toBe(403);
    expect((await as('reader', batchesRoute.GET, 'GET', 'erp/books/x/payment-batches', book())).status).toBe(403);
    const read = await callRoute(batchRoute.GET, 'GET', w.T1, 'erp/payment-batches/x', params, { key });
    const write = await callRoute(cancelRoute.POST, 'POST', w.T1, 'erp/payment-batches/x/cancel', params, { key, body: { expectedVersion: 1, cancelCode: 'NOT_NEEDED' } });
    expect([read.status, write.status]).toEqual([403, 403]);
    mockSession.ctx = await w.ctxOf(w.T2, 'owner2');
    const abroad = await callRoute(batchRoute.GET, 'GET', w.T2, 'erp/payment-batches/x', params);
    mockSession.ctx = null;
    expect(abroad.status).toBe(404);
});

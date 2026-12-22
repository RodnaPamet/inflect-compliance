/**
 * PAYING WHAT A DECLARATION SAYS A MONTH OWES (Inflect Business P24), against
 * the real database with synthetic people. The newest approved declaration
 * says the whole of each liability; a proposal is only what nothing carries
 * yet, somebody else approves it, and nothing leaves while the filing of the
 * month is in doubt. Nothing here contacts a bank or НАП.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { prismaTestClient } from '../helpers/db';
import { cmd } from '../helpers/erp-bank-fixture';
import { session } from '../helpers/erp-hr-routes';
import { amountsIn, reasonOf, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import { openPayoutShop, type DeclarationInput, type Owed, type PayoutShop } from '../helpers/erp-payroll-payments';
import type { RequestContext } from '@/app-layer/types';
import {
    closeDeclarationDispute, listDeclarationDisputes, openDeclarationDispute, readDeclarationDispute, type DisputeReceipt,
} from '@/app-layer/usecases/erp/hr/declarations/disputes';
import { proposeDeclarationPayments, readDeclarationPayments, readDeclarationPaymentsOf } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { decideErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { listErpPaymentBatches, readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import {
    createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation, listErpPaymentObligations, withdrawErpPaymentObligation,
} from '@/app-layer/usecases/erp/payment-obligations';
import * as closeRoute from '@/app/api/t/[tenantSlug]/erp/hr/declarations/disputes/[disputeId]/close/route';
import * as disputesRoute from '@/app/api/t/[tenantSlug]/erp/hr/declarations/disputes/route';
import * as paymentsRoute from '@/app/api/t/[tenantSlug]/erp/hr/declarations/[declarationId]/payments/route';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
// The brakes are leaf modules, so stopping is rehearsed without editing them.
const mockBrake = { payments: true };
jest.mock('@/lib/erp/declarations/brakes', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/declarations/brakes') }, {
    ERP_DECLARATION_PAYMENTS_ACTIVE: { enumerable: true, get: () => mockBrake.payments },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let s: PayoutShop;
let people: PaidPerson[];
let runId: string;
let nap: string;
/** Each test files its own month, so none meets another's payments. */
let nextMonth = 0;
const freshMonth = () => { nextMonth += 1; return `${2026 + Math.floor((nextMonth - 1) / 12)}-${String(((nextMonth - 1) % 12) + 1).padStart(2, '0')}`; };
const OWED: Owed = { STATE_INSURANCE: 100_011, HEALTH_INSURANCE: 40_022 };

beforeAll(async () => {
    s = await openPayoutShop(prisma, 'decl-pay');
    people = [await s.shop.person('Synthetic One'), await s.shop.person('Synthetic Two'), await s.shop.person('Synthetic Three')];
    await s.shop.work(people, '2026-07');
    await s.shop.approveMonth('2026-07');
    runId = (await s.shop.pay('2026-07')).runId;
    nap = await s.payee('TAX_AUTHORITY');
});
afterAll(async () => {
    await s.close();
    await prisma.$disconnect();
});
afterEach(() => { mockBrake.payments = true; });

const declare = (period: string, owed: Owed = OWED, more: Partial<DeclarationInput> = {}) => s.declare({ period, owed, people, runIds: [runId], ...more });
const propose = (id: string, more: Record<string, unknown> = {}, ctx: RequestContext = s.clerk) => proposeDeclarationPayments(ctx, id, { payeeId: nap, commandId: cmd(), ...more });
const outcomes = (r: Awaited<ReturnType<typeof propose>>) => Object.fromEntries(r.results.map((x) => [x.liability, x.outcome]));
const askedFor = (period: string) => prisma.erpPaymentObligation.findMany({ where: { tenantId: s.tenantId, sourceKey: { contains: `:${period}:` } }, orderBy: [{ sourceKey: 'asc' }, { sourceRevision: 'asc' }] });
const month = (period: string, declarationKind: 'CONTRIBUTIONS' | 'TAX' = 'CONTRIBUTIONS') => ({ bookId: s.bookId, declarationKind, periodLabel: period });
/** An approved amount of a fresh month, in a batch nobody has submitted. */
async function batched(period: string, kind: 'TAX' | 'PAYROLL' = 'TAX', more: Partial<DeclarationInput> = {}) {
    const id = await declare(period, { STATE_INSURANCE: 77_033 }, more);
    const { results } = await propose(id);
    const obligationId = results[0].obligationId as string;
    await s.approve(obligationId);
    return { id, obligationId, batch: await s.draft(kind, [obligationId]) };
}
const counts = async () => ({ amounts: await prisma.erpPaymentObligation.count({ where: { tenantId: s.tenantId } }), lines: await prisma.erpPaymentInstruction.count({ where: { tenantId: s.tenantId } }) });

test('each liability becomes one amount to pay, proposed and never approved by its filing', async () => {
    const period = freshMonth();
    const id = await declare(period);
    const made = await propose(id);
    expect(outcomes(made)).toEqual({ STATE_INSURANCE: 'PROPOSED', HEALTH_INSURANCE: 'PROPOSED' });
    const rows = await askedFor(period);
    expect(rows.map((r) => [r.sourceKey, r.sourceRevision, r.obligationKind, r.obligationSource, r.amountMinor, r.obligationStatus, r.payeeId, r.dueDay.toISOString().slice(0, 10)])).toEqual([
        [`decl:CONTRIBUTIONS:${period}:HEALTH_INSURANCE`, 1, 'TAX', 'PAYROLL_DECLARATION', 40_022, 'PROPOSED', nap, '2026-08-25'],
        [`decl:CONTRIBUTIONS:${period}:STATE_INSURANCE`, 1, 'TAX', 'PAYROLL_DECLARATION', 100_011, 'PROPOSED', nap, '2026-08-25'],
    ]);
    // Each is owed on the account the run posted it to.
    const map = await prisma.erpPayRun.findFirstOrThrow({ where: { id: runId }, select: { postingMapId: true } });
    const accounts = await prisma.erpAccount.findMany({ where: { id: { in: rows.map((r) => r.ledgerAccountId) } }, select: { id: true, label: true } });
    expect(map.postingMapId).not.toBeNull();
    expect(rows.map((r) => accounts.find((a) => a.id === r.ledgerAccountId)?.label)).toEqual(['Payable HEALTH_INSURANCE', 'Payable STATE_INSURANCE']);

    // The trail names the amount to pay, never how much it is.
    const audit = await prisma.auditLog.findMany({ where: { tenantId: s.tenantId, entityId: { in: rows.map((r) => r.id) } } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['CREATE', 'ERP_PAYMENT_OBLIGATION_CREATED']));
    expect(amountsIn(JSON.stringify(audit), rows.map((r) => r.amountMinor))).toEqual([]);

    const before = await counts();
    await s.settle(id, 'ACCEPTED');
    expect(await counts()).toEqual(before);
    expect((await askedFor(period)).map((r) => r.obligationStatus)).toEqual(['PROPOSED', 'PROPOSED']);
    expect(await readDeclarationPaymentsOf(s.clerk, id)).toMatchObject({
        ...month(period), declarationId: id, sequence: 1, disputed: false, can: { propose: false },
        liabilities: [{ liability: 'STATE_INSURANCE', outcome: 'COVERED', whole: '1000.11', carried: '1000.11', toPropose: '0.00', overpaid: '0.00' }, { liability: 'HEALTH_INSURANCE', outcome: 'COVERED' }],
    });
});

test('a replay, a second click and two people at once leave one amount each', async () => {
    const period = freshMonth();
    const id = await declare(period);
    const commandId = cmd();
    const settled = await Promise.allSettled([propose(id, { commandId }), propose(id, { commandId }), propose(id), propose(id, {}, s.releaser)]);
    expect(settled.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(await askedFor(period)).toHaveLength(2);
    expect(outcomes(await propose(id, { commandId: cmd() }))).toEqual({ STATE_INSURANCE: 'COVERED', HEALTH_INSURANCE: 'COVERED' });

    // Rejected, it is owed again; the command that asked for it stays answered.
    const again = freshMonth();
    const other = await declare(again, { STATE_INSURANCE: 5_055 });
    const first = await propose(other, { commandId });
    await decideErpPaymentObligation(s.approver, first.results[0].obligationId as string, { expectedVersion: 1, decision: 'REJECT' });
    expect(await propose(other, { commandId })).toMatchObject({ results: [{ outcome: 'EXISTING', obligationId: first.results[0].obligationId }] });
    expect(outcomes(await propose(other))).toEqual({ STATE_INSURANCE: 'PROPOSED' });
    expect((await askedFor(again)).map((r) => [r.sourceRevision, r.obligationStatus])).toEqual([[1, 'REJECTED'], [2, 'PROPOSED']]);
    expect(await reasonOf(propose(other, { commandId, payeeId: await s.payee('TAX_AUTHORITY') }))).toBe('ERP_PAYMENT_OBLIGATION_COMMAND_REUSED');
});

test('a later declaration proposes only what it adds, and nothing when it changes nothing', async () => {
    const period = freshMonth();
    const first = await declare(period);
    await propose(first);
    await s.settle(first);
    const before = await counts();

    const same = await declare(period);
    expect(outcomes(await propose(same))).toEqual({ STATE_INSURANCE: 'COVERED', HEALTH_INSURANCE: 'COVERED' });
    expect(await counts()).toEqual(before);
    expect(await reasonOf(propose(first))).toBe('ERP_DECLARATION_NOT_NEWEST');
    await s.settle(same);

    const more = await declare(period, { STATE_INSURANCE: 103_044, HEALTH_INSURANCE: 40_022 });
    expect((await readDeclarationPayments(s.clerk, month(period))).liabilities[0]).toMatchObject({ outcome: 'TO_PROPOSE', whole: '1030.44', carried: '1000.11', toPropose: '30.33' });
    expect(outcomes(await propose(more))).toEqual({ STATE_INSURANCE: 'PROPOSED', HEALTH_INSURANCE: 'COVERED' });
    const rows = await prisma.erpPaymentObligation.findMany({ where: { sourceKey: `decl:CONTRIBUTIONS:${period}:STATE_INSURANCE` }, orderBy: { sourceRevision: 'asc' } });
    // Both stand at once: each is a part of one month's whole.
    expect(rows.map((r) => [r.sourceRevision, r.amountMinor, r.obligationStatus, r.obligationKind])).toEqual([[1, 100_011, 'PROPOSED', 'TAX'], [2, 3_033, 'PROPOSED', 'TAX']]);
    await s.settle(more);

    const less = await declare(period, { STATE_INSURANCE: 100_011 });
    const view = await propose(less);
    expect(outcomes(view)).toEqual({ STATE_INSURANCE: 'OVERPAID', HEALTH_INSURANCE: 'OVERPAID' });
    expect(view.payments.liabilities[0]).toMatchObject({ overpaid: '30.33', toPropose: '0.00', withdrawable: expect.arrayContaining([{ id: rows[1].id, version: 1 }]) });
    expect(view.payments.liabilities[1]).toMatchObject({ whole: '0.00', dueOn: null, overpaid: '400.22' });
    // Taking the later part back settles it.
    await withdrawErpPaymentObligation(s.clerk, rows[1].id, { expectedVersion: 1 });
    expect((await readDeclarationPayments(s.clerk, month(period))).liabilities[0]).toMatchObject({ outcome: 'COVERED', overpaid: '0.00' });
});

test('the database holds the whole, the source and the payee for any writer', async () => {
    const period = freshMonth();
    const id = await declare(period, { STATE_INSURANCE: 9_000 });
    await propose(id);
    const [row] = await askedFor(period);
    const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = row as typeof row & { updatedAt?: Date };
    const insert = (more: Record<string, unknown>) => prisma.erpPaymentObligation.create({ data: { ...copy, sourceRevision: 2, commandId: cmd(), ...more } as never });
    await expect(insert({ amountMinor: 1 })).rejects.toThrow('ERP_DECLARATION_PAYMENT_EXCEEDS');
    await expect(insert({ sourceKey: `decl:CONTRIBUTIONS:${period}:INCOME_TAX`, amountMinor: 1 })).rejects.toThrow('ERP_DECLARATION_PAYMENT_EXCEEDS');
    await expect(insert({ payeeId: await s.payee('EMPLOYEE') })).rejects.toThrow('ERP_PAYMENT_OBLIGATION_SOURCE');
    await expect(insert({ obligationSource: 'MANUAL', obligationKind: 'PAYROLL', sourceKey: 'TYPED-1' })).rejects.toThrow('ERP_PAYMENT_OBLIGATION_SOURCE');
    await expect(insert({ obligationSource: 'SOMETHING', sourceKey: 'X' })).rejects.toThrow(/ERP_PAYMENT_OBLIGATION_SOURCE|check constraint/);
    // A typed amount still has at most one live revision.
    const typed = { obligationSource: 'MANUAL', sourceKey: `TYPED-${period}`, amountMinor: 5 };
    await insert({ ...typed, sourceRevision: 1 });
    await expect(insert({ ...typed, sourceRevision: 2 })).rejects.toThrow(/Unique constraint/);
});

test('totals over fewer than three people are one person\'s pay: hidden everywhere without the payroll key', async () => {
    const period = freshMonth();
    const secret = [77_033];
    const { obligationId, batch } = await batched(period, 'PAYROLL', { people: people.slice(0, 2) });
    expect(await prisma.erpPaymentObligation.findFirst({ where: { id: obligationId } })).toMatchObject({ obligationKind: 'PAYROLL', payeeId: nap });
    expect((await readErpPaymentBatch(s.clerk, batch.id)).total).toBe('770.33');

    const [one, list, shown, batches] = [
        await getErpPaymentObligation(s.blind, obligationId), await listErpPaymentObligations(s.blind, s.bookId, { limit: 100 }),
        await readErpPaymentBatch(s.blind, batch.id), await listErpPaymentBatches(s.blind, s.bookId, { limit: 100 }),
    ];
    expect(one).toMatchObject({ redacted: true, amount: null, label: null, payee: null, sourceKey: null, dueDay: null });
    expect(shown).toMatchObject({ linesWithheld: true, lines: null, total: null, contentHash: null });
    for (const read of [one, list, shown, batches]) expect(amountsIn(JSON.stringify(read), secret)).toEqual([]);
    expect(await reasonOf(decideErpPaymentObligation(s.blind, obligationId, { expectedVersion: 2, decision: 'REJECT' }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(readDeclarationPayments(s.blind, month(period)))).toBe('ERP_PAYROLL_VIEW_REQUIRED');

    // Nor does the trail say it, from the usecase or from the automatic rows.
    const audit = await prisma.auditLog.findMany({ where: { tenantId: s.tenantId, OR: [{ entityId: { in: [obligationId, batch.id] } }, { entity: { contains: 'Payment' } }] } });
    expect(audit.length).toBeGreaterThan(0);
    expect(amountsIn(JSON.stringify(audit), secret)).toEqual([]);

    // A later declaration of one person says that person's change, however many the month has.
    const wide = freshMonth();
    const all = await declare(wide);
    await propose(all);
    await s.settle(all);
    await propose(await declare(wide, { STATE_INSURANCE: 100_999, HEALTH_INSURANCE: 40_022 }, { people: people.slice(0, 1), peopleCount: 3 }));
    expect((await askedFor(wide)).filter((r) => r.sourceKey.endsWith('STATE_INSURANCE')).map((r) => [r.amountMinor, r.obligationKind])).toEqual([[100_011, 'TAX'], [988, 'PAYROLL']]);
});

test('somebody else approves, and a payment to the tax authority leaves only through a provider', async () => {
    const period = freshMonth();
    const id = await declare(period, { STATE_INSURANCE: 77_033 });
    const obligationId = (await propose(id)).results[0].obligationId as string;
    expect(await reasonOf(decideErpPaymentObligation(s.clerk, obligationId, { expectedVersion: 1, decision: 'APPROVE' }))).toMatch(/SELF|PERSON/);
    await s.approve(obligationId);
    const signed = await s.sign(await s.draft('TAX', [obligationId]));
    expect((await readErpPaymentBatch(s.releaser, signed.id)).can.channels).toEqual(['PROVIDER']);
    expect(await reasonOf(releaseErpPaymentBatch(s.releaser, signed.id, { expectedVersion: signed.version, channel: 'BANK_FILE' }))).toBe('ERP_PAYMENT_FILE_TAX_UNCONFIRMED');
    await releaseErpPaymentBatch(s.releaser, signed.id, { expectedVersion: signed.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    // What is on its way still counts as carried.
    expect(outcomes(await propose(id))).toEqual({ STATE_INSURANCE: 'COVERED' });
});

test('a month in doubt stops at approval and at release, and goes on once closed', async () => {
    const period = freshMonth();
    const { id, batch } = await batched(period);
    await s.settle(id, 'REJECTED');
    const signed = await s.submit(batch);
    const opened = await openDeclarationDispute(s.clerk, { ...month(period), openCode: 'RESULT_UNCLEAR' });
    expect(opened).toMatchObject({ replayed: false, dispute: { open: true, openCode: 'RESULT_UNCLEAR', can: { close: false } } });
    expect(await openDeclarationDispute(s.clerk, { ...month(period), openCode: 'RESULT_UNCLEAR' })).toMatchObject({ replayed: true, dispute: { id: opened.dispute.id } });
    expect((await readDeclarationPayments(s.clerk, month(period))).disputed).toBe(true);
    expect((await readErpPaymentBatch(s.clerk, batch.id)).lines?.map((l) => l.itemDisputed)).toEqual([true]);

    const approve = () => decideErpPaymentBatch(s.approver, signed.id, { expectedVersion: signed.version, decision: 'APPROVE', contentHash: signed.contentHash as string });
    expect(await reasonOf(approve())).toBe('ERP_DECLARATION_DISPUTED');
    const close = (ctx: RequestContext, more: Record<string, unknown> = {}): Promise<DisputeReceipt> =>
        closeDeclarationDispute(ctx, opened.dispute.id, { expectedVersion: 1, closeCode: 'OPENED_IN_ERROR', note: 'Synthetic: seen in the portal', ...more } as never);
    expect(await reasonOf(close(s.approver, { closeCode: 'RECONCILED' }))).toBe('ERP_DECLARATION_NOT_ACCEPTED');
    expect(await reasonOf(close(s.approver, { note: ' ' }))).toBe('ERP_FIELD_INVALID');
    // Whoever filed the month does not settle the doubt about it.
    expect(await reasonOf(close(s.clerk))).toBe('ERP_DECLARATION_SECOND_PERSON');
    expect(await close(s.approver)).toMatchObject({ replayed: false, dispute: { open: false, note: 'Synthetic: seen in the portal', version: 2 } });
    expect(await close(s.approver)).toMatchObject({ replayed: true });
    expect(await reasonOf(close(s.releaser, { expectedVersion: 2 }))).toBe('ERP_DECLARATION_DISPUTE_CLOSED');

    const { batch: approved } = await approve();
    const second = await openDeclarationDispute(s.clerk, { ...month(period), openCode: 'RESULT_UNCLEAR' });
    const release = () => releaseErpPaymentBatch(s.releaser, approved.id, { expectedVersion: approved.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    expect(await reasonOf(release())).toBe('ERP_DECLARATION_DISPUTED');
    // Behind the usecase the database refuses the same.
    await expect(prisma.erpPaymentBatch.update({ where: { id: approved.id }, data: { batchStatus: 'RELEASED', releasedByUserId: s.releaser.userId as string, releasedAt: new Date(), version: { increment: 1 } } as never }))
        .rejects.toThrow('ERP_DECLARATION_DISPUTED');
    // Another month's payments are not held.
    expect((await readDeclarationPayments(s.clerk, month('2026-01'))).disputed).toBe(false);
    await closeDeclarationDispute(s.approver, second.dispute.id, { expectedVersion: 1, closeCode: 'OPENED_IN_ERROR', note: 'Synthetic: settled' });
    await release();

    const list = await listDeclarationDisputes(s.approver, { bookId: s.bookId, periodLabel: period });
    expect(list).toMatchObject({ truncated: false, items: [{ open: false }, { open: false }] });
    expect(await listDeclarationDisputes(s.approver, { bookId: s.bookId, periodLabel: period, state: 'OPEN' })).toMatchObject({ items: [] });
    expect((await readDeclarationDispute(s.approver, second.dispute.id)).note).toBe('Synthetic: settled');
    const kept = await prisma.$queryRawUnsafe<{ disputeNote: string }[]>('SELECT "disputeNote" FROM "ErpDeclarationDispute" WHERE "id" = $1', second.dispute.id);
    expect(kept[0].disputeNote).not.toContain('Synthetic');
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: s.tenantId, entityId: { in: [second.dispute.id, opened.dispute.id] } } }))).not.toContain('Synthetic: ');
    expect(await reasonOf(openDeclarationDispute(s.clerk, { ...month('2025-01'), openCode: 'RESULT_UNCLEAR' }))).toBe('ERP_DECLARATION_MISSING');
});

test('an accepted filing closes a doubt as reconciled', async () => {
    const period = freshMonth();
    await s.settle(await declare(period), 'ACCEPTED');
    const { dispute } = await openDeclarationDispute(s.clerk, { ...month(period), openCode: 'RESULT_UNCLEAR' });
    expect((await closeDeclarationDispute(s.approver, dispute.id, { expectedVersion: 1, closeCode: 'RECONCILED', note: 'Synthetic: matched' })).dispute).toMatchObject({ open: false, closeCode: 'RECONCILED' });
});

test('an amount somebody typed by hand is not asked for twice without saying so', async () => {
    const period = freshMonth();
    const account = (await askedFor('2026-01'))[0].ledgerAccountId;
    const { obligation: { id: typedId } } = await createErpPaymentObligation(s.clerk, s.bookId, {
        obligationKind: 'TAX', sourceKey: `TYPED-NAP-${period}`, sourceRevision: 1, label: 'Typed', payeeId: await s.payee('TAX_AUTHORITY'), ledgerAccountId: account, amount: '660.66', currency: 'EUR', dueDay: '2026-08-02', commandId: cmd(),
    });
    const id = await declare(period, { STATE_INSURANCE: 66_066, HEALTH_INSURANCE: 1_212 });
    const refused = await propose(id).then(() => null, (e: { details?: Record<string, unknown> }) => e.details);
    expect(refused).toMatchObject({ reason: 'ERP_DECLARATION_POSSIBLE_DUPLICATE', obligationIds: [typedId] });
    expect(await askedFor(period)).toEqual([]);
    expect(await reasonOf(propose(id, { acknowledgedDuplicates: ['another'] }))).toBe('ERP_DECLARATION_POSSIBLE_DUPLICATE');
    expect(outcomes(await propose(id, { acknowledgedDuplicates: [typedId] }))).toEqual({ STATE_INSURANCE: 'PROPOSED', HEALTH_INSURANCE: 'PROPOSED' });
});

test('who is paid, from which account and from which declaration is asked before anything is written', async () => {
    const period = freshMonth();
    const id = await declare(period);
    expect(await reasonOf(propose(id, { payeeId: undefined }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(propose(id, { payeeId: await s.payee('EMPLOYEE') }))).toBe('ERP_PAYMENT_OBLIGATION_PAYEE');
    expect(await reasonOf(propose(id, { payeeId: 'nobody' }))).toMatch(/Payee not found/);
    expect(await reasonOf(propose('nothing'))).toBe('ERP_HR_NOT_FOUND');
    mockBrake.payments = false;
    expect(await reasonOf(propose(id))).toBe('ERP_DECLARATION_PAYMENTS_PAUSED');
    expect((await readDeclarationPaymentsOf(s.clerk, id)).can.propose).toBe(false);
    mockBrake.payments = true;
    expect(await askedFor(period)).toEqual([]);
    // One payee for one liability, another for the rest.
    const other = await s.payee('TAX_AUTHORITY');
    await propose(id, { payees: { HEALTH_INSURANCE: other } });
    expect((await askedFor(period)).map((r) => r.payeeId)).toEqual([other, nap]);
    // Without a run there is no account to pay from.
    const bare = await declare(freshMonth(), OWED, { runIds: [] });
    expect(outcomes(await propose(bare))).toEqual({ STATE_INSURANCE: 'ACCOUNT_NOT_PAYABLE', HEALTH_INSURANCE: 'ACCOUNT_NOT_PAYABLE' });
});

test('only a person holding every key proposes, and the routes say the same', async () => {
    const id = await declare(freshMonth());
    const without = (key: 'payroll_view' | 'bank_view' | 'treasury_view'): RequestContext =>
        ({ ...s.clerk, appPermissions: { ...s.clerk.appPermissions, erp: { ...s.clerk.appPermissions.erp, [key]: false } } });
    expect(await reasonOf(propose(id, {}, without('payroll_view')))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(propose(id, {}, without('bank_view')))).toBe('ERP_BANK_VIEW_REQUIRED');
    expect(await reasonOf(propose(id, {}, without('treasury_view')))).toMatch(/ERP_TREASURY/);
    for (const notAPerson of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' as const }]) {
        expect(await reasonOf(propose(id, {}, { ...s.clerk, ...notAPerson } as RequestContext))).not.toBe('accepted');
        expect(await reasonOf(openDeclarationDispute({ ...s.clerk, ...notAPerson } as RequestContext, { ...month('2026-01'), openCode: 'RESULT_UNCLEAR' }))).not.toBe('accepted');
    }

    const slug = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.tenantId } })).slug;
    const as = (ctx: RequestContext) => Object.assign(session, { userId: ctx.userId, tenantId: s.tenantId });
    const call = async (handler: unknown, params: Record<string, string>, body?: unknown, search = '') => {
        const req = new NextRequest(`http://localhost/api/t/${slug}/erp/hr/declarations${search}`, {
            method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const res = await (handler as (r: NextRequest, c: unknown) => Promise<Response>)(req, { params: Promise.resolve({ tenantSlug: slug, ...params }) });
        return { status: res.status, body: await res.json() };
    };
    as(s.clerk);
    expect((await call(paymentsRoute.POST, { declarationId: id }, { payeeId: nap, commandId: randomUUID(), amount: '1.00' })).status).toBe(400);
    expect((await call(paymentsRoute.POST, { declarationId: id }, { payeeId: nap })).status).toBe(400);
    const commandId = randomUUID();
    expect((await call(paymentsRoute.POST, { declarationId: id }, { payeeId: nap, commandId })).status).toBe(201);
    expect((await call(paymentsRoute.POST, { declarationId: id }, { payeeId: nap, commandId })).status).toBe(200);
    expect((await call(paymentsRoute.GET, { declarationId: id })).body.liabilities).toHaveLength(2);
    const period = '2026-01';
    const opened = await call(disputesRoute.POST, {}, { ...month(period), openCode: 'RESULT_UNCLEAR' });
    expect(opened.status).toBe(201);
    expect((await call(disputesRoute.POST, {}, { ...month(period), openCode: 'RESULT_UNCLEAR' })).status).toBe(200);
    expect((await call(disputesRoute.GET, {}, undefined, `?bookId=${s.bookId}&state=OPEN`)).body.items).toHaveLength(1);
    expect((await call(disputesRoute.GET, {}, undefined, '?state=OPEN')).status).toBe(400);
    as(s.approver);
    const closed = await call(closeRoute.POST, { disputeId: opened.body.dispute.id }, { expectedVersion: 1, closeCode: 'OPENED_IN_ERROR', note: 'Synthetic: closed' });
    expect(closed).toMatchObject({ status: 200, body: { dispute: { open: false } } });
    as(s.blind);
    expect((await call(paymentsRoute.GET, { declarationId: id })).status).toBe(403);
    expect((await call(paymentsRoute.POST, { declarationId: id }, { payeeId: nap, commandId: randomUUID() })).status).toBe(403);
});

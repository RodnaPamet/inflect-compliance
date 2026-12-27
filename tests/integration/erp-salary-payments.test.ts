/**
 * PAYING A SALARY PAYROLL PREPARED (Inflect Business P24), against the real
 * database with synthetic people. Each instruction of an approved run becomes
 * one amount to pay, to the account the instruction names; a second person
 * approves it, and payroll cannot take an instruction back while a payment of
 * it may still leave, nor a payment leave for one taken back. No bank is
 * contacted.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { prismaTestClient } from '../helpers/db';
import { cmd } from '../helpers/erp-bank-fixture';
import { session } from '../helpers/erp-hr-routes';
import { payeeIban } from '../helpers/erp-payment-fixture';
import { amountsIn, reasonOf, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import { openPayoutShop, type PayoutShop } from '../helpers/erp-payroll-payments';
import type { RequestContext } from '@/app-layer/types';
import { openDeclarationDispute } from '@/app-layer/usecases/erp/hr/declarations/disputes';
import { registerSalaryPayments, readSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { completeErpSalaryInstructions, withdrawErpSalaryInstruction } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { decideErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { cancelErpPaymentBatch, readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation, withdrawErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { retireErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import * as paymentsRoute from '@/app/api/t/[tenantSlug]/erp/hr/payroll/runs/[runId]/payments/route';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
// The synthetic provider, with silence a test may put in its place.
const mockProvider = { silent: false };
jest.mock('@/lib/erp/payment-provider/resolve', () => {
    const { syntheticPaymentProvider: real } = jest.requireActual('@/lib/erp/payment-provider/synthetic');
    return { paymentProviderFor: () => ({ ...real, submit: async (r: unknown) => { if (mockProvider.silent) throw new Error('socket'); return real.submit(r); } }) };
});
const mockBrake = { payments: true, payout: true };
jest.mock('@/lib/erp/declarations/brakes', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/declarations/brakes') }, {
    ERP_DECLARATION_PAYMENTS_ACTIVE: { enumerable: true, get: () => mockBrake.payments },
}));
jest.mock('@/lib/erp/payroll/brakes', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/payroll/brakes') }, {
    ERP_PAYROLL_PAYOUT_ACTIVE: { enumerable: true, get: () => mockBrake.payout },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
const HEAD = ['twice', 'typed', 'withdrawn', 'unknown', 'moved', 'missing', 'steady', 'racing'] as const;
type Who = (typeof HEAD)[number];
let s: PayoutShop;
let runId: string;
const people = {} as Record<Who, PaidPerson>;
const ibans = {} as Record<Who, string>;
const payees = {} as Record<Who, string>;

beforeAll(async () => {
    s = await openPayoutShop(prisma, 'salary-pay');
    for (const who of HEAD) {
        ibans[who] = payeeIban();
        people[who] = await s.shop.person(`Synthetic ${who}`, { iban: ibans[who] });
        if (who !== 'missing') payees[who] = await s.payee('EMPLOYEE', ibans[who]);
    }
    await s.shop.work(Object.values(people), JULY);
    await s.shop.approveMonth(JULY);
    runId = (await s.shop.pay(JULY)).runId;
});
afterAll(async () => {
    await s.close();
    await prisma.$disconnect();
});
afterEach(() => { Object.assign(mockBrake, { payments: true, payout: true }); mockProvider.silent = false; });

const viewOf = async (who: Who, run = runId) => {
    const found = (await readSalaryPayments(s.clerk, run)).items.find((i) => i.employmentId === people[who].id);
    if (!found) throw new Error(`no instruction for ${who}`);
    return found;
};
const register = async (who: Who, more: Record<string, unknown> = {}, ctx: RequestContext = s.clerk) =>
    (await registerSalaryPayments(ctx, runId, { instructionKeys: [(await viewOf(who)).instructionKey], commandId: cmd(), ...more })).items[0];
/** An approved amount for this person, in a batch. */
async function batched(who: Who) {
    const made = await register(who);
    const obligationId = made.obligationId as string;
    await s.approve(obligationId);
    return { obligationId, batch: await s.draft('PAYROLL', [obligationId]) };
}
const instructionOf = async (who: Who) => prisma.erpSalaryInstruction.findFirstOrThrow({
    where: { tenantId: s.tenantId, employmentId: people[who].id, instructionStatus: 'PREPARED' }, select: { id: true, version: true, runId: true, instructionKey: true },
});
async function takeBack(who: Who, withdrawalCode: 'WRONG_ACCOUNT' | 'WRONG_AMOUNT' = 'WRONG_ACCOUNT') {
    const i = await instructionOf(who);
    return withdrawErpSalaryInstruction(s.approver, i.runId, i.id, { expectedVersion: i.version, withdrawalCode, confirmNotPaid: true });
}
const release = (b: { id: string; version: number }) => releaseErpPaymentBatch(s.releaser, b.id, { expectedVersion: b.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });

test('an instruction becomes one amount to pay, however often and by however many it is asked for', async () => {
    const before = await viewOf('twice');
    expect(before).toMatchObject({ state: 'READY', code: null, obligation: null, paid: '0.00', accountChangedSinceApproval: false });
    const commandId = cmd();
    const keys = [before.instructionKey];
    const ask = (ctx: RequestContext, id: string) => registerSalaryPayments(ctx, runId, { instructionKeys: keys, commandId: id });
    const all = await Promise.all([ask(s.clerk, commandId), ask(s.clerk, commandId), ask(s.releaser, cmd()), ask(s.clerk, cmd())]);
    expect(all.map((r) => r.items[0].outcome).sort()).toEqual(['CREATED', 'EXISTING', 'EXISTING', 'EXISTING']);
    const rows = await prisma.erpPaymentObligation.findMany({ where: { tenantId: s.tenantId, sourceKey: before.instructionKey } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ obligationSource: 'SALARY_INSTRUCTION', obligationKind: 'PAYROLL', sourceRevision: 1, obligationStatus: 'PROPOSED', payeeId: payees.twice, currency: 'EUR' });
    expect((rows[0].amountMinor / 100).toFixed(2)).toBe(before.amount);
    expect(await prisma.erpAccount.findUnique({ where: { id: rows[0].ledgerAccountId }, select: { label: true } })).toEqual({ label: 'Payable NET_PAY' });
    expect(await viewOf('twice')).toMatchObject({ state: 'ASKED', obligation: { id: rows[0].id, status: 'PROPOSED', inPayments: '0.00' } });

    expect(await reasonOf(decideErpPaymentObligation(rows[0].createdByUserId === s.clerk.userId ? s.clerk : s.releaser, rows[0].id, { expectedVersion: 1, decision: 'APPROVE' }))).toMatch(/SELF|PERSON/);
    // Without the payroll key nobody learns the amount or whose it is, and the trail says neither.
    expect(await getErpPaymentObligation(s.blind, rows[0].id)).toMatchObject({ redacted: true, amount: null, payee: null, sourceKey: null });
    const said = JSON.stringify([
        await getErpPaymentObligation(s.blind, rows[0].id), all,
        await prisma.auditLog.findMany({ where: { tenantId: s.tenantId, OR: [{ entityId: rows[0].id }, { action: { startsWith: 'ERP_PAYMENT' } }] } }),
    ]);
    expect(said).toContain('ERP_PAYMENT_OBLIGATION_CREATED');
    expect(amountsIn(said, [rows[0].amountMinor])).toEqual([]);
    for (const word of [people.twice.name, ibans.twice]) expect(said).not.toContain(word);
});

test('a salary typed by hand is not asked for twice without saying so', async () => {
    const { amount, payOn } = await viewOf('typed');
    const account = await prisma.erpAccount.findFirstOrThrow({ where: { tenantId: s.tenantId, label: 'Payable NET_PAY' } });
    await createErpPaymentObligation(s.clerk, s.bookId, {
        obligationKind: 'PAYROLL', sourceKey: 'TYPED-SALARY', sourceRevision: 1, label: 'Typed', payeeId: payees.typed, ledgerAccountId: account.id, amount, currency: 'EUR', dueDay: payOn, commandId: cmd(),
    });
    const typed = await prisma.erpPaymentObligation.findFirstOrThrow({ where: { tenantId: s.tenantId, sourceKey: 'TYPED-SALARY' } });
    expect(await register('typed')).toMatchObject({ outcome: 'EXCLUDED', code: 'POSSIBLE_DUPLICATE', obligationId: null, duplicates: [typed.id] });
    expect(await viewOf('typed')).toMatchObject({ state: 'EXCLUDED', code: 'POSSIBLE_DUPLICATE' });
    // Saying it is not the same salary registers it, so the act stays offered.
    expect((await readSalaryPayments(s.clerk, runId)).can.register).toBe(true);
    expect(await register('typed', { acknowledgedDuplicates: [typed.id] })).toMatchObject({ outcome: 'CREATED' });
});

test('payroll takes an instruction back only once no payment of it can leave', async () => {
    const { obligationId, batch } = await batched('withdrawn');
    expect(await reasonOf(takeBack('withdrawn'))).toBe('ERP_PAYROLL_INSTRUCTION_IN_PAYMENT');
    await cancelErpPaymentBatch(s.clerk, batch.id, { expectedVersion: batch.version, cancelCode: 'NOT_NEEDED' });
    // Approved still means it could be paid.
    expect(await reasonOf(takeBack('withdrawn'))).toBe('ERP_PAYROLL_INSTRUCTION_IN_PAYMENT');
    const i = await instructionOf('withdrawn');
    await expect(prisma.erpSalaryInstruction.update({ where: { id: i.id }, data: { instructionStatus: 'WITHDRAWN', withdrawalCode: 'WRONG_ACCOUNT', withdrawnByUserId: s.approver.userId as string, withdrawnAt: new Date(), version: i.version + 1 } }))
        .rejects.toThrow('ERP_PAYROLL_INSTRUCTION_IN_PAYMENT');
    await withdrawErpPaymentObligation(s.clerk, obligationId, { expectedVersion: 2 });
    await takeBack('withdrawn');
    expect((await registerSalaryPayments(s.clerk, runId, { instructionKeys: [i.instructionKey, 'no-such-key'], commandId: cmd() })).items.map((r) => [r.outcome, r.code])).toEqual([['EXCLUDED', 'WITHDRAWN'], ['EXCLUDED', 'NOT_FOUND']]);

    // For any writer, an instruction taken back takes no payment.
    const row = await prisma.erpPaymentObligation.findUniqueOrThrow({ where: { id: obligationId } });
    const { id: _id, createdAt: _c, decidedAt: _d, decidedByUserId: _b, withdrawnAt: _w, withdrawnByUserId: _y, ...copy } = row;
    await expect(prisma.erpPaymentObligation.create({ data: { ...copy, obligationStatus: 'PROPOSED', version: 1, sourceRevision: 2, commandId: cmd() } as never })).rejects.toThrow('ERP_PAYROLL_INSTRUCTION_GONE');
});

test('an unanswered payment holds its instruction until somebody says it was refused', async () => {
    const { obligationId, batch } = await batched('unknown');
    const signed = await s.sign(batch);
    mockProvider.silent = true;
    await release(signed);
    const line = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: batch.id } });
    expect(line.lineState).toBe('UNKNOWN');
    expect(await reasonOf(takeBack('unknown'))).toBe('ERP_PAYROLL_INSTRUCTION_IN_PAYMENT');
    expect(await reasonOf(withdrawErpPaymentObligation(s.clerk, obligationId, { expectedVersion: 2 }))).not.toBe('accepted');
    await recordErpPaymentNotice(s.approver, line.id, { expectedVersion: line.version, state: 'REJECTED', code: 'REFUSED_BY_BANK', at: new Date().toISOString(), evidenceRef: 'SYN-NOTICE', commandId: cmd() });
    await withdrawErpPaymentObligation(s.clerk, obligationId, { expectedVersion: 2 });
    await takeBack('unknown');
});

test('a changed account is paid only to a payee checked since, and a batch naming the old one stops', async () => {
    const { obligationId, batch } = await batched('moved');
    const signed = await s.sign(batch);
    // The payee is replaced behind the payment: its account is no longer checked.
    const old = await prisma.erpPayee.findUniqueOrThrow({ where: { id: payees.moved } });
    await retireErpPayee(s.clerk, old.id, { expectedVersion: old.version, retireCode: 'ACCOUNT_CHANGED' });
    expect(await reasonOf(release(signed))).not.toBe('accepted');
    await cancelErpPaymentBatch(s.clerk, signed.id, { expectedVersion: signed.version, cancelCode: 'NOT_NEEDED' });
    await withdrawErpPaymentObligation(s.clerk, obligationId, { expectedVersion: 2 });
    await takeBack('moved');

    const moved = payeeIban();
    const early = await s.payee('EMPLOYEE', moved);
    await s.shop.bank(people.moved, moved);
    await completeErpSalaryInstructions(s.clerk, runId);
    expect(await viewOf('moved')).toMatchObject({ accountChangedSinceApproval: true, state: 'EXCLUDED', code: 'PAYEE_NOT_REVERIFIED' });
    expect(await register('moved')).toMatchObject({ outcome: 'EXCLUDED', code: 'PAYEE_NOT_REVERIFIED', accountChangedSinceApproval: true });
    await retireErpPayee(s.clerk, early, { expectedVersion: 2, retireCode: 'ACCOUNT_CHANGED' });
    expect(await register('moved')).toMatchObject({ outcome: 'EXCLUDED', code: 'PAYEE_MISSING' });
    const pending = await s.payee('EMPLOYEE', moved, false);
    expect(await register('moved')).toMatchObject({ outcome: 'EXCLUDED', code: 'PAYEE_NOT_VERIFIED' });
    await retireErpPayee(s.clerk, pending, { expectedVersion: 1, retireCode: 'ENTERED_IN_ERROR' });
    await s.payee('EMPLOYEE', moved);
    expect(await register('moved')).toMatchObject({ outcome: 'CREATED', accountChangedSinceApproval: true });
});

test('the brakes stop registering, and only a person holding every key may', async () => {
    mockBrake.payments = false;
    expect(await reasonOf(register('racing'))).toBe('ERP_DECLARATION_PAYMENTS_PAUSED');
    Object.assign(mockBrake, { payments: true, payout: false });
    expect(await reasonOf(register('racing'))).toMatch(/^ERP_PAYROLL_.*PAUSED$/);
    mockBrake.payout = true;
    const without = (key: 'payroll_view' | 'bank_view' | 'treasury_view'): RequestContext =>
        ({ ...s.clerk, appPermissions: { ...s.clerk.appPermissions, erp: { ...s.clerk.appPermissions.erp, [key]: false } } });
    expect(await reasonOf(register('racing', {}, without('payroll_view')))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(register('racing', {}, without('bank_view')))).toBe('ERP_BANK_VIEW_REQUIRED');
    expect(await reasonOf(register('racing', {}, without('treasury_view')))).toMatch(/ERP_TREASURY/);
    for (const notAPerson of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' as const }]) {
        expect(await reasonOf(register('racing', {}, { ...s.clerk, ...notAPerson } as RequestContext))).not.toBe('accepted');
        expect(await reasonOf(readSalaryPayments({ ...s.clerk, ...notAPerson } as RequestContext, runId))).not.toBe('accepted');
    }
    expect((await viewOf('racing')).obligation).toBeNull();

    const slug = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.tenantId } })).slug;
    const call = async (ctx: RequestContext, body?: unknown) => {
        Object.assign(session, { userId: ctx.userId, tenantId: s.tenantId });
        const req = new NextRequest(`http://localhost/api/t/${slug}/erp/hr/payroll/runs/${runId}/payments`, {
            method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const res = await ((body === undefined ? paymentsRoute.GET : paymentsRoute.POST) as unknown as (r: NextRequest, c: unknown) => Promise<Response>)(req, { params: Promise.resolve({ tenantSlug: slug, runId }) });
        return { status: res.status, body: await res.json() };
    };
    const keys = [(await viewOf('racing')).instructionKey];
    expect((await call(s.clerk, { instructionKeys: keys, commandId: randomUUID(), amount: '1.00' })).status).toBe(400);
    expect((await call(s.clerk, { instructionKeys: keys })).status).toBe(400);
    expect((await call(s.blind, { instructionKeys: keys, commandId: randomUUID() })).status).toBe(403);
    expect((await call(s.blind)).status).toBe(403);
    const commandId = randomUUID();
    expect((await call(s.clerk, { instructionKeys: keys, commandId })).status).toBe(201);
    expect((await call(s.clerk, { instructionKeys: keys, commandId })).status).toBe(200);
    expect((await call(s.clerk)).body.items.length).toBeGreaterThan(0);
});

test('one person without a payee holds nobody else back', async () => {
    const { items } = await registerSalaryPayments(s.clerk, runId, { commandId: cmd() });
    const of = (key: string) => items.find((i) => i.instructionKey === key);
    expect(of((await viewOf('missing')).instructionKey)).toMatchObject({ outcome: 'EXCLUDED', code: 'PAYEE_MISSING' });
    expect(of((await viewOf('steady')).instructionKey)).toMatchObject({ outcome: 'CREATED' });
    expect(JSON.stringify(items)).not.toMatch(/Synthetic|BG\d\d/);
});

test('a batch whose instruction was taken back stops, in the usecase and behind it', async () => {
    // Nothing takes one back while it is being paid, so the guard is set aside for the test.
    const steady = await viewOf('steady');
    const obligationId = steady.obligation?.id as string;
    await s.approve(obligationId);
    const submitted = await s.submit(await s.draft('PAYROLL', [obligationId]));
    const i = await instructionOf('steady');
    await prisma.$transaction([
        prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
        prisma.$executeRawUnsafe(`UPDATE "ErpSalaryInstruction" SET "instructionStatus" = 'WITHDRAWN', "withdrawalCode" = 'WRONG_AMOUNT', "withdrawnByUserId" = $2, "withdrawnAt" = now(), "version" = "version" + 1 WHERE "id" = $1`, i.id, s.approver.userId),
    ]);
    const approve = () => decideErpPaymentBatch(s.approver, submitted.id, { expectedVersion: submitted.version, decision: 'APPROVE', contentHash: submitted.contentHash as string });
    expect(await reasonOf(approve())).toBe('ERP_PAYROLL_INSTRUCTION_GONE');
    await expect(prisma.erpPaymentBatch.update({ where: { id: submitted.id }, data: { batchStatus: 'APPROVED', approvedAt: new Date(), approvalExpiresAt: new Date(Date.now() + 86_400_000), version: { increment: 1 } } as never }))
        .rejects.toThrow('ERP_PAYROLL_INSTRUCTION_GONE');
    expect((await readErpPaymentBatch(s.clerk, submitted.id)).status).toBe('SUBMITTED');
});

test('payroll and payments working on one book at once wait for each other and never deadlock', async () => {
    await s.shop.work(Object.values(people), AUGUST);
    await s.shop.approveMonth(AUGUST);
    const run = await s.shop.prepare(AUGUST);
    await s.declare({ owed: { STATE_INSURANCE: 1_000 }, people: Object.values(people).slice(0, 3), runIds: [runId] });
    const obligationId = (await viewOf('racing')).obligation?.id as string;
    await s.approve(obligationId);
    const drafts = [0, 1, 2].map(() => s.draft('PAYROLL', [obligationId]).then((b) => s.submit(b)));
    const all = await Promise.allSettled([
        s.shop.decide(run, { acknowledgeSmallGroup: true, acknowledgeIsolated: true }),
        ...drafts,
        register('twice'), register('typed'), takeBack('racing'),
        openDeclarationDispute(s.clerk, { bookId: s.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: JULY, openCode: 'RESULT_UNCLEAR' }),
    ]);
    const why = all.map((r) => (r.status === 'fulfilled' ? 'done' : ((r.reason as { details?: { reason?: string } }).details?.reason ?? `raw: ${(r.reason as Error).message}`)));
    expect(why.filter((w) => /raw|deadlock|timeout/i.test(w))).toEqual([]);
    expect(why[0]).toBe('done');
    expect(why[6]).toBe('ERP_PAYROLL_INSTRUCTION_IN_PAYMENT');
    // Only one batch holds the amount.
    expect(why.slice(1, 4).filter((w) => w === 'done')).toHaveLength(1);
    expect(await prisma.erpPaymentInstruction.count({ where: { tenantId: s.tenantId, obligationId, lineState: { not: 'WITHDRAWN' } } })).toBe(1);
});

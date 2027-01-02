/**
 * WHAT A FILING MAY DO TO A PAYMENT: NOTHING (Inflect Business P24.H). A real
 * month of payroll is filed, refused, answered twice and filed again, beside
 * the amounts to pay it says are owed, against the real database. Synthetic
 * people; nothing leaves, no bank and no authority is contacted.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { payeeIban } from '../helpers/erp-payment-fixture';
import { cmd, JULY, openFilingShop, results, type FilingShop } from '../helpers/erp-declaration-review';
import { amountsIn, reasonOf } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { discardDeclaration, prepareDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { closeDeclarationDispute, openDeclarationDispute } from '@/app-layer/usecases/erp/hr/declarations/disputes';
import { proposeDeclarationPayments, readDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { registerSalaryPayments, readSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { readDeclaration } from '@/app-layer/usecases/erp/hr/declarations/views';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { decideErpPaymentObligation, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const NAMES = ['Синтетична Тестова Алфова', 'Синтетична Тестова Бетова', 'Синтетична Тестова Гамова', 'Синтетична Тестова Делтова', 'Синтетична Тестова Епсилонова'];
let s: FilingShop;
let nap: string;
const ibans = NAMES.map(() => payeeIban());

beforeEach(async () => {
    s = await openFilingShop(prisma, 'filing-pay', NAMES, Object.fromEntries(NAMES.map((n, i) => [n, { iban: ibans[i] }])));
    nap = await s.w.payee('TAX_AUTHORITY');
});
afterEach(async () => {
    Object.assign(payrollBrakes, { dispatch: true, prepare: true, payments: true });
    await s.close();
});
afterAll(() => prisma.$disconnect());

/** Everything money could have moved in. */
const money = async () => ({
    amounts: await s.payments(),
    batches: await prisma.erpPaymentBatch.findMany({ where: { tenantId: s.w.tenantId }, orderBy: { id: 'asc' }, select: { id: true, batchStatus: true, version: true } }),
    sent: await prisma.erpPaymentDispatch.count({ where: { tenantId: s.w.tenantId } }),
    salaries: await prisma.erpSalaryInstruction.findMany({ where: { tenantId: s.w.tenantId }, orderBy: { id: 'asc' }, select: { id: true, instructionStatus: true, version: true } }),
    journals: await prisma.erpJournal.count({ where: { tenantId: s.w.tenantId } }),
});
const propose = (declarationId: string, ctx: RequestContext = s.w.clerk, commandId = cmd()) => proposeDeclarationPayments(ctx, declarationId, { payeeId: nap, commandId });
const july = () => ({ bookId: s.w.bookId, declarationKind: 'CONTRIBUTIONS' as const, periodLabel: JULY });
const recordsOf = async (id: string) => (await readDeclaration(s.w.clerk, id)).records;
const winners = (all: ReadonlyArray<PromiseSettledResult<unknown>>) => all.filter((r) => r.status === 'fulfilled').length;
const refusals = (all: ReadonlyArray<PromiseSettledResult<unknown>>) =>
    all.flatMap((r) => (r.status === 'rejected' ? [(r.reason as { details?: { reason?: string } }).details?.reason ?? String(r.reason)] : [])).sort();

it('moves no money at any step of a filing, answered, refused or answered twice', async () => {
    const d = await s.approved(await s.prepare());
    const before = await money();
    expect(before.amounts).toEqual([]);
    const { NAP_D1, NAP_D6 } = await s.filed(d.id, 'P1');
    expect(await money()).toEqual(before);
    await propose(d.id);
    const asked = await money();
    expect(asked.amounts.length).toBeGreaterThan(0);
    expect(asked.amounts.every((a) => a.obligationStatus === 'PROPOSED')).toBe(true);

    const records = await recordsOf(d.id);
    const partly = await s.decide(NAP_D1, 'PARTLY_ACCEPTED', { records: results(records, [records[1].id]) });
    await s.decide(NAP_D6, 'REJECTED', { codes: ['E-6'] });
    // The same number again, on its own attempt and on the other one.
    expect(await s.receipt(NAP_D1, 'P1-NAP_D1')).toMatchObject({ status: 'PARTLY_ACCEPTED', replayed: true });
    expect(await reasonOf(s.receipt(NAP_D6, 'P1-NAP_D1'))).not.toBe('accepted');
    expect(partly.status).toBe('PARTLY_ACCEPTED');
    expect(await money()).toEqual(asked);

    // The refused person and form 6 go again. The month owes the same, so nothing more is asked.
    const again = await s.approved(await s.prepare());
    const sent = await recordsOf(again.id);
    expect(sent.map((r) => r.employmentId)).toEqual([records[1].employmentId]);
    expect((await propose(again.id)).results.every((r) => ['COVERED', 'NOTHING_DUE'].includes(r.outcome))).toBe(true);
    await s.accepted(again.id, 'P2');
    expect(await money()).toEqual(asked);
    expect((await s.month()).reconciled).toBe(true);
    // What was taken the first time keeps its first number.
    const first = await recordsOf(d.id);
    expect(first.filter((r) => r.result === 'ACCEPTED').map((r) => r.acceptedReference)).toEqual(NAMES.slice(1).map(() => 'P1-NAP_D1'));
});

it('hides one person\'s rise from treasury, also when it is filed beside others sent again', async () => {
    const d = await s.approved(await s.prepare());
    await propose(d.id);
    const { NAP_D1, NAP_D6 } = await s.filed(d.id, 'H1');
    const records = await recordsOf(d.id);
    // Three are refused for reasons of their own; nothing about their pay is wrong.
    await s.decide(NAP_D1, 'PARTLY_ACCEPTED', { records: results(records, records.slice(0, 3).map((r) => r.id)) });
    await s.decide(NAP_D6, 'ACCEPTED');
    const five = s.people.find((p) => p.id === records[4].employmentId)!;
    await s.raise(five, '100.00');
    const next = await s.approved(await s.prepare('CONTRIBUTIONS', { increaseBasis: 'PAY_FOR_MONTH' }));
    expect((await recordsOf(next.id)).length).toBe(4);
    await propose(next.id);
    const rows = await prisma.erpPaymentObligation.findMany({ where: { tenantId: s.w.tenantId, sourceRevision: 2 } });
    expect(rows.length).toBeGreaterThan(0);
    expect([...new Set(rows.map((r) => r.obligationKind))]).toEqual(['PAYROLL']);
    const seen = JSON.stringify(await listErpPaymentObligations(s.w.blind, s.w.bookId, {}));
    expect(amountsIn(seen, rows.map((r) => r.amountMinor))).toEqual([]);
});

it('asks for each amount once, whoever asks at the same moment', async () => {
    const d = await s.approved(await s.prepare());
    const id = cmd();
    const all = await Promise.allSettled([propose(d.id, s.w.clerk, id), propose(d.id, s.w.clerk, id), propose(d.id, s.w.releaser), propose(d.id, s.w.releaser)]);
    expect(refusals(all)).toEqual([]);
    const rows = await prisma.erpPaymentObligation.findMany({ where: { tenantId: s.w.tenantId }, select: { sourceKey: true } });
    expect(new Set(rows.map((r) => r.sourceKey)).size).toBe(rows.length);
    const view = await readDeclarationPayments(s.w.clerk, july());
    expect(view.liabilities.every((l) => l.toPropose === '0.00' && l.carried === l.whole)).toBe(true);
});

it('registers each salary once, and none from a filing', async () => {
    for (const iban of ibans.slice(0, 3)) await s.w.payee('EMPLOYEE', iban);
    const run = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId: s.w.tenantId } });
    const ask = (ctx: RequestContext) => registerSalaryPayments(ctx, run.id, { commandId: cmd() });
    const [a, b] = await Promise.all([ask(s.w.clerk), ask(s.w.releaser)]);
    const created = [...a.items, ...b.items].filter((i) => i.outcome === 'CREATED');
    expect(created.length).toBe(3);
    expect(new Set(created.map((i) => i.instructionKey)).size).toBe(3);
    // Somebody without a checked payee is named, never paid by guess.
    expect((await readSalaryPayments(s.w.clerk, run.id)).items.filter((i) => i.state === 'EXCLUDED').map((i) => i.code)).toEqual(['PAYEE_MISSING', 'PAYEE_MISSING']);
    const before = await money();
    const d = await s.approved(await s.prepare());
    const { NAP_D1, NAP_D6 } = await s.filed(d.id, 'S1');
    await s.decide(NAP_D1, 'REJECTED', { codes: ['E'] });
    await s.decide(NAP_D6, 'REJECTED', { codes: ['E'] });
    expect(await money()).toEqual(before);
});

it('releases a payment or puts its month in doubt first, never both unnoticed', async () => {
    const d = await s.approved(await s.prepare());
    const made = (await propose(d.id)).results.filter((r) => r.outcome === 'PROPOSED');
    for (const [round, r] of made.slice(0, 3).entries()) {
        await s.w.approve(r.obligationId as string);
        const signed = await s.w.sign(await s.w.draft('TAX', [r.obligationId as string]));
        const release = () => releaseErpPaymentBatch(s.w.releaser, signed.id, { expectedVersion: signed.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
        const doubt = () => openDeclarationDispute(s.w.clerk, { ...july(), openCode: 'RESULT_UNCLEAR' });
        const [released, doubted] = await Promise.allSettled(round % 2 === 0 ? [release(), doubt()] : (await Promise.allSettled([doubt(), release()])).reverse().map((x) => (x.status === 'fulfilled' ? Promise.resolve(x.value) : Promise.reject(x.reason))));
        expect(doubted.status).toBe('fulfilled');
        const sent = await prisma.erpPaymentDispatch.count({ where: { tenantId: s.w.tenantId, batchId: signed.id } });
        if (released.status === 'rejected') {
            expect(refusals([released])).toEqual(['ERP_DECLARATION_DISPUTED']);
            expect(sent).toBe(0);
        } else expect(sent).toBe(1);
        // Whichever came first, nothing leaves from here on.
        const open = await prisma.erpDeclarationDispute.findFirstOrThrow({ where: { tenantId: s.w.tenantId, closedAt: null } });
        if (sent === 0) expect(await reasonOf(release())).toBe('ERP_DECLARATION_DISPUTED');
        const close = () => closeDeclarationDispute(s.w.approver, open.id, { expectedVersion: open.version, closeCode: 'OPENED_IN_ERROR', note: 'Synthetic: seen in the portal' });
        expect(winners(await Promise.allSettled([close(), close()]))).toBe(2);
        if (sent === 0) await release();
        expect(await prisma.erpPaymentDispatch.count({ where: { tenantId: s.w.tenantId, batchId: signed.id } })).toBe(1);
    }
});

it('puts a declaration aside only while nothing it owes is on its way, whoever is quicker', async () => {
    const d = await s.approved(await s.prepare());
    const all = await Promise.allSettled([propose(d.id), discardDeclaration(s.w.approver, d.id, { expectedVersion: d.version, discardCode: 'NOT_SUBMITTED' })]);
    expect(winners(all)).toBe(1);
    const rows = await s.payments();
    expect((await readDeclaration(s.w.clerk, d.id)).status).toBe(rows.length > 0 ? 'APPROVED' : 'DISCARDED');
});

it('prepares, approves and hands off once when two people act together', async () => {
    const two = await Promise.allSettled([s.prepare('CONTRIBUTIONS', {}, s.w.clerk), s.prepare('CONTRIBUTIONS', {}, s.w.releaser)]);
    expect([winners(two), refusals(two)]).toEqual([1, ['ERP_DECLARATION_OPEN']]);
    const d = await s.approved((two.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<FilingShop['prepare']>>>).value).catch((e: unknown) => e as Error);
    if (d instanceof Error) throw d;
    const tries = await Promise.allSettled([s.ready(d.id), s.ready(d.id)]);
    expect([winners(tries), refusals(tries)]).toEqual([1, ['ERP_DECLARATION_ATTEMPT_OPEN']]);
    const ready = Object.values((tries.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<FilingShop['ready']>>>).value);
    const hands = await Promise.allSettled([s.handOff(ready), s.handOff(ready)]);
    expect(winners(hands)).toBe(1);
    const [a] = ready;
    const now = await prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id: a.id } });
    const got = await s.receipt({ ...a, version: now.version }, 'R1');
    const answers = await Promise.allSettled([s.decide(got, 'ACCEPTED'), s.decide(got, 'REJECTED', { codes: ['E'] })]);
    expect(winners(answers)).toBe(1);
    expect(await prisma.erpDeclarationAttemptEvent.count({ where: { attemptId: a.id, toStatus: { in: ['ACCEPTED', 'REJECTED'] } } })).toBe(1);
});

it('keeps paying and answering apart when new work is stopped', async () => {
    const d = await s.approved(await s.prepare());
    const filed = await s.filed(d.id, 'B1');
    Object.assign(payrollBrakes, { dispatch: false, prepare: false, payments: false });
    expect(await reasonOf(propose(d.id))).toBe('ERP_DECLARATION_PAYMENTS_PAUSED');
    expect(await reasonOf(prepareDeclaration(s.w.clerk, { bookId: s.w.bookId, declarationKind: 'TAX', periodLabel: '2026-08', commandId: cmd() }))).toBe('ERP_DECLARATION_PREPARE_PAUSED');
    // What is out is still answered and read.
    await s.decide(filed.NAP_D1, 'ACCEPTED');
    await s.decide(filed.NAP_D6, 'ACCEPTED');
    expect((await s.month()).reconciled).toBe(true);
    expect((await readDeclarationPayments(s.w.clerk, july())).liabilities.some((l) => l.outcome === 'TO_PROPOSE')).toBe(true);
    Object.assign(payrollBrakes, { payments: true });
    const made = (await propose(d.id)).results[0].obligationId as string;
    Object.assign(payrollBrakes, { payments: false });
    // Deciding an amount already asked for is recovery, not new work.
    await decideErpPaymentObligation(s.w.approver, made, { expectedVersion: 1, decision: 'REJECT', note: 'Synthetic' } as never);
});

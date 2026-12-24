/**
 * P27 rule 13, PAYMENTS AFTER A DATABASE RESTORE (Inflect Business), against
 * the real database with row-level security live. The provider is the synthetic
 * one, in process, with a counter on it.
 *
 * What matters: a payment caught on its way is held and never sent again, and
 * one the restored database forgot is not settled while its item still looks
 * owed, because the next batch would pay it a second time.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PaymentRequest } from '@/lib/erp/payment-provider/contract';
import { prismaTestClient } from '../helpers/db';
import { RESTORE_SIGN_OFF } from '../helpers/erp-cutover-path';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { CODES, cmd } from '../helpers/erp-bank-fixture';
import { payDay, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { BIC, IBAN_TWO } from '../helpers/erp-payment-master-fixture';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { cancelErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { listErpLostEffects, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { listErpSettleChoices } from '@/app-layer/usecases/erp/cutover/settle-choices';
import { createErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';

const mockSubmitted: PaymentRequest[] = [];
jest.mock('@/lib/erp/payment-provider/resolve', () => {
    const { syntheticPaymentProvider: real } = jest.requireActual('@/lib/erp/payment-provider/synthetic');
    return { paymentProviderFor: () => ({ ...real, submit: async (r: PaymentRequest) => { mockSubmitted.push(r); return real.submit(r); }, statusOf: (r: PaymentRequest) => real.statusOf(r) }) };
});
// A process that dies after sending: the answer's audit row throws once, so its transaction rolls back.
const mockCrash = { on: false };
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: unknown[]) => {
            if (mockCrash.on && (args[2] as { action?: string } | undefined)?.action === 'ERP_PAYMENT_PROVIDER_ANSWERED') {
                mockCrash.on = false;
                throw new Error('simulated crash');
            }
            return (actual.logEvent as (...a: unknown[]) => unknown)(...args);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erprsp');
let b: PaymentBook;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpLostEffect.deleteMany(q), (q) => prisma.erpNumberFloor.deleteMany(q), (q) => prisma.moduleDispatchHold.deleteMany(q), ...paymentTables(prisma),
    ]);
    await prisma.$disconnect();
});

const PROVIDER = { channel: 'PROVIDER' as const, provider: 'SYNTHETIC' as const };
const lineOf = (batchId: string) => prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId } });
const withErpKeys = (ctx: RequestContext, keys: Partial<RequestContext['appPermissions']['erp']>): RequestContext => ({
    ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, ...keys } },
});
async function customerCredit(documentRef: string, amount: string): Promise<string> {
    const sourceId = cmd();
    await postErpSourceEvent(await b.clerk(), b.bookId, {
        eventId: sourceId, sourceSystem: 'TEST_SALES', documentType: 'CREDIT', sourceId, revision: 1, effectType: 'CREDIT', subledger: 'RECEIVABLE', entryDate: payDay(),
        lines: [{ accountCode: CODES.revenue, side: 'DEBIT', amount }, { accountCode: CODES.receivable, side: 'CREDIT', amount, customerId: b.customerId, documentRef }],
    });
    return (await prisma.erpOpenItem.findFirstOrThrow({ where: { tenantId: w.T1, documentRef } })).id;
}
async function typedSalary(amount: string): Promise<string> {
    const clerk = withErpKeys(await b.clerk(), { payroll_view: true });
    const ledgerAccountId = (await createErpAccount(clerk, b.bookId, { code: '421', label: 'Salaries payable', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    const { payee } = await createErpPayee(clerk, b.bookId, { payeeKind: 'EMPLOYEE', legalName: 'Synthetic Person', iban: IBAN_TWO, bic: BIC, commandId: cmd() });
    const made = await createErpPaymentObligation(clerk, b.bookId, {
        obligationKind: 'PAYROLL', sourceKey: 'SAL/1', sourceRevision: 1, label: 'Salary', payeeId: payee.id, ledgerAccountId, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    });
    return made.obligation.id;
}

test('a payment on its way is held, and a forgotten one is settled only once its item is no longer owed', async () => {
    const [bill, forgotten] = [await b.payable('IN-FLIGHT', '50.00'), await b.payable('FORGOTTEN', '70.00')];
    const parts = await b.payable('IN-PARTS', '100.00');
    const payee = await b.payee('Alfa EOOD');
    const sending = await b.approved([b.line(bill, payee, '50.00')]);
    mockCrash.on = true;
    await expect(releaseErpPaymentBatch(await b.owner(), sending.id, { expectedVersion: sending.version, ...PROVIDER })).rejects.toThrow('simulated crash');
    expect((await lineOf(sending.id)).lineState).toBe('DISPATCHED');

    // The backup kept the second batch approved; it was released after the restore point. A third batch, and its bill, are gone.
    const kept = await b.approved([b.line(forgotten, payee, '70.00')]);
    const books = (await prisma.erpBook.findMany({ where: { tenantId: w.T1 } })).map((x) => ({ bookId: x.id, highestNumber: 0 }));
    const paid = (reference: string, sourceReference: string) => ({ kind: 'PAYMENT_BATCH', bookId: b.bookId, reference, sourceReference, day: payDay() });
    const manifest = { contract: 'erp-restore-manifest/1', books, effects: [paid(kept.id, forgotten), paid('lostbatch0001', 'lostbill0001'), paid('partbatch0001', parts), paid('partbatch0002', parts), paid(sending.id, bill)] };
    const placed = await placeErpRestoreHold({ tenantSlug: w.T1, restoredFromAt: new Date(), manifest });
    expect(placed).toMatchObject({ lostEffects: { PAYMENT_BATCH: 4 }, madeUncertain: { payments: 1 }, numberFloors: 0 });
    expect(await lineOf(sending.id)).toMatchObject({ lineState: 'UNKNOWN', stateCode: 'RESTORE_UNCERTAIN', holdOwnerUserId: w.user.owner });
    expect(await prisma.erpPaymentDispatch.findFirstOrThrow({ where: { batchId: sending.id } })).toMatchObject({ dispatchState: 'UNKNOWN' });

    const owner = await b.owner();
    // Somebody who reads the books, not the payments: a number, and never which kind it is.
    const bookkeeper = withErpKeys(owner, { treasury_view: false });
    const ran = await runErpRestoreChecks(bookkeeper);
    expect(ran.hold).toMatchObject({ checksPassed: false, withheld: { effects: 5, checksFailed: 1 } });
    expect(ran.hold?.lastChecks?.map((c) => c.kind)).toEqual(['DOCUMENTS', 'FILINGS', 'STOCK', 'OBJECTS']);
    expect(JSON.stringify([ran, await readErpRestoreStanding(bookkeeper)])).not.toMatch(/payment|payroll|declaration/i);
    const unseen = await listErpLostEffects(bookkeeper, { state: 'OPEN' });
    expect(unseen).toEqual({ items: [], nextCursor: null, withheld: 4 });
    const hidden = await prisma.erpLostEffect.findFirstOrThrow({ where: { tenantId: w.T1, sourceReference: 'lostbill0001' } });
    expect(await reasonOf(settleErpLostEffect(bookkeeper, hidden.id, { expectedVersion: 1, settlement: 'CONFIRMED_ABSENT', evidenceReference: 'X-1' }))).toBe('status-404');
    const refused = await releaseErpRestoreHold(bookkeeper, { expectedVersion: ran.hold?.version as number, ...RESTORE_SIGN_OFF }).catch((e: unknown) => e as { details: object });
    expect(refused).toMatchObject({ details: { reason: 'ERP_RESTORE_CHECKS_FAILED', withheldFailed: 1 } });
    expect(JSON.stringify((refused as { details: object }).details)).not.toMatch(/payment/i);
    expect((await listErpLostEffects(owner, { state: 'OPEN' })).withheld).toBe(0);

    const paymentsCheck = async () => (await runErpRestoreChecks(owner)).hold?.lastChecks?.find((c) => c.kind === 'PAYMENTS');
    expect((await paymentsCheck())?.codes).toEqual(['LOST_EFFECT_OPEN', 'PAYMENT_UNRESOLVED']);
    // The bank took the first: a person says so, and nothing is sent again.
    const line = await lineOf(sending.id);
    await recordErpPaymentNotice(await b.clerk(), line.id, { expectedVersion: line.version, state: 'ACCEPTED', at: new Date().toISOString(), evidenceRef: 'BANK-MESSAGE-1', commandId: cmd() });
    expect((await paymentsCheck())?.codes).toEqual(['LOST_EFFECT_OPEN']);

    // The second: planned, then still owed, then matched to the bank's own line.
    const open = (await listErpLostEffects(owner, { state: 'OPEN' })).items;
    const second = open.find((e) => e.sourceReference === forgotten)!;
    const third = open.find((e) => e.sourceReference === 'lostbill0001')!;
    const outside = { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE' as const, evidenceReference: 'STATEMENT-1' };
    expect(await reasonOf(settleErpLostEffect(owner, second.id, { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: kept.id }))).toBe('ERP_LOST_PAYMENT_NOT_AGAIN');
    expect(await reasonOf(settleErpLostEffect(owner, second.id, outside))).toBe('ERP_LOST_PAYMENT_PLANNED');
    await cancelErpPaymentBatch(await b.clerk(), kept.id, { expectedVersion: kept.version, cancelCode: 'NOT_NEEDED' });
    expect(await reasonOf(settleErpLostEffect(owner, second.id, outside))).toBe('ERP_LOST_PAYMENT_STILL_OWED');
    await b.matched(await b.movedOut('70.00'), [{ openItemId: forgotten, amount: '70.00' }]);
    const twice = await Promise.all([settleErpLostEffect(owner, second.id, outside), settleErpLostEffect(await b.controller(), second.id, outside)]);
    expect(twice.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(twice[0]).toMatchObject({ state: 'SETTLED', settlement: 'SETTLED_OUTSIDE', settledTargetId: forgotten });
    expect(await reasonOf(settleErpLostEffect(owner, second.id, { ...outside, evidenceReference: 'STATEMENT-2' }))).toBe('ERP_LOST_EFFECT_SETTLED');

    // The third: its bill is entered again and named, and only then settled.
    expect(await reasonOf(settleErpLostEffect(owner, third.id, outside))).toBe('ERP_LOST_PAYMENT_ITEM_MISSING');
    expect(await listErpSettleChoices(owner, third.id)).toEqual({ items: [], truncated: false, withheld: 0 });
    const entered = await b.payable('FORGOTTEN-BILL', '30.00');
    const credit = await customerCredit('CREDIT-1', '30.00');
    const salary = await typedSalary('1234.56');
    // Offered by name: the bill entered since. What a customer has to its credit is never what a payment paid.
    const offered = await listErpSettleChoices(owner, third.id);
    expect(offered).toEqual({
        items: [{ id: entered, label: 'FORGOTTEN-BILL', party: 'Seller EOOD', amount: '30.00', currency: 'EUR', day: payDay() }], truncated: false, withheld: 1,
    });
    expect(await reasonOf(settleErpLostEffect(owner, third.id, { ...outside, targetId: credit }))).toBe('ERP_LOST_PAYMENT_ITEM_MISSING');
    expect((await listErpSettleChoices(withErpKeys(owner, { payroll_view: true }), third.id)).items.map((c) => [c.id, c.amount])).toEqual([[entered, '30.00'], [salary, '1234.56']]);
    // A bill of before the restore point is offered for the payment that named it, and nobody else reads any.
    expect((await listErpSettleChoices(owner, second.id)).items.map((c) => c.id)).toEqual([entered, forgotten]);
    expect(await reasonOf(listErpSettleChoices(bookkeeper, third.id))).toBe('status-404');
    expect(await reasonOf(settleErpLostEffect(owner, third.id, { ...outside, targetId: entered }))).toBe('ERP_LOST_PAYMENT_STILL_OWED');
    await b.matched(await b.movedOut('30.00'), [{ openItemId: entered, amount: '30.00' }]);
    expect(await settleErpLostEffect(owner, third.id, { ...outside, targetId: entered })).toMatchObject({ settledTargetId: entered });

    // Two part payments of one item: each is settled by its own line on the statement, never both by one.
    const [partA, partB] = open.filter((e) => e.sourceReference === parts);
    expect(await reasonOf(settleErpLostEffect(owner, partA.id, outside))).toBe('ERP_LOST_PAYMENT_STILL_OWED');
    await b.matched(await b.movedOut('40.00'), [{ openItemId: parts, amount: '40.00' }]);
    expect(await settleErpLostEffect(owner, partA.id, outside)).toMatchObject({ settledTargetId: parts });
    expect(await reasonOf(settleErpLostEffect(owner, partB.id, outside))).toBe('ERP_LOST_PAYMENT_STILL_OWED');
    await b.matched(await b.movedOut('35.00'), [{ openItemId: parts, amount: '35.00' }]);
    expect(await settleErpLostEffect(owner, partB.id, outside)).toMatchObject({ settledTargetId: parts });

    const passed = await runErpRestoreChecks(owner);
    expect(passed.hold?.lastChecks?.filter((c) => !c.passed)).toEqual([]);
    await releaseErpRestoreHold(owner, { expectedVersion: passed.hold?.version as number, ...RESTORE_SIGN_OFF }, { republish: async () => ({ queued: 0, failed: 0 }) });
    expect((await readErpRestoreStanding(owner)).held).toBe(false);

    // Nothing left twice: one request went out, and no bill can be paid again.
    expect(mockSubmitted).toHaveLength(1);
    for (const [item, amount] of [[bill, '50.00'], [forgotten, '70.00'], [entered, '30.00'], [parts, '40.00']]) {
        expect(await reasonOf(b.approved([b.line(item, payee, amount)]))).toBe('ERP_PAYMENT_EXCEEDS');
    }
});

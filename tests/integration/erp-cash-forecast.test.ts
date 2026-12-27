/**
 * The dated cash forecast of a book (Inflect Business P21), against the real
 * database with row-level security live: what is held, what payments reserve
 * and what falls due stay apart, and nothing is counted twice while a payment
 * goes from prepared to settled.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, grantRestricted, postedInvoice } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, TREASURY_KEYS, type PaymentBook } from '../helpers/erp-payment-fixture';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';
import { closeErpCashBox, createErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { allocateErpOpenItems, raiseErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { dayAfter } from '@/lib/erp/cash-forecast';

const mockCap = { items: 2000, obligations: 1000 };
jest.mock('@/lib/erp/cash-forecast', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/cash-forecast') }, {
    ERP_FORECAST_ITEMS_MAX: { enumerable: true, get: () => mockCap.items },
    ERP_FORECAST_OBLIGATIONS_MAX: { enumerable: true, get: () => mockCap.obligations },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpcf${++n}`);
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '1000.00' });
});
afterEach(async () => {
    jest.useRealTimers();
    Object.assign(mockCap, { items: 2000, obligations: 1000 });
    await w.tearDown([
        (q) => prisma.erpCashCount.deleteMany(q), (q) => prisma.erpCashVoucher.deleteMany(q), (q) => prisma.erpCashBox.deleteMany(q), ...paymentTables(prisma),
    ]);
});
afterAll(async () => { await prisma.$disconnect(); });

const read = async (query: Parameters<typeof readErpCashForecast>[2] = {}) => readErpCashForecast(await b.clerk(), b.bookId, query);
type View = Awaited<ReturnType<typeof read>>;
const eurOf = (v: View) => v.currencies.find((c) => c.currency === 'EUR') as View['currencies'][number];
const mainOf = (v: View) => v.holdings.find((h) => h.id === b.bankAccountId) as View['holdings'][number];
const sum = (texts: string[]) => (texts.reduce((t, x) => t + Math.round(Number(x) * 100), 0) / 100).toFixed(2);
/** Actual, reserved, available, all that is expected out, and the last running figure. */
const figures = (v: View) => {
    const c = eurOf(v);
    return [c.actual, c.reserved, c.available, sum(c.days.map((d) => d.forecastOut)), c.days[c.days.length - 1].running];
};
/** Only the open days: `[day, reserved out, in, out]`. */
const busy = (v: View) => eurOf(v).days.filter((d) => sum([d.reservedOut, d.forecastIn, d.forecastOut]) !== '0.00').map((d) => [d.day, d.reservedOut, d.forecastIn, d.forecastOut]);
/** The clock stands still; timers and the database driver do not. */
const at = (instant: string) => jest.useFakeTimers({
    now: new Date(instant), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
});
async function obligation(kind: 'TAX' | 'PAYROLL', label: string, amount: string, dueDay: string, ledgerAccountId: string) {
    const ctx = await b.clerk();
    const { payee } = await createErpPayee(ctx, b.bookId, { payeeKind: kind === 'TAX' ? 'TAX_AUTHORITY' : 'EMPLOYEE', legalName: `Payee of ${label}`, iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'BANK_CONFIRMATION', verifyEvidenceRef: 'LETTER' });
    const made = await createErpPaymentObligation(ctx, b.bookId, {
        obligationKind: kind, sourceKey: `K-${cmd()}`, sourceRevision: 1, label, payeeId: payee.id, ledgerAccountId, amount, currency: 'EUR', dueDay, commandId: cmd(),
    });
    await decideErpPaymentObligation(await b.owner(), made.obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
    return { id: made.obligation.id, payeeId: payee.id };
}
/** The money leaves the bank account and somebody else approves the match with the bill. */
async function paidByBank(openItemId: string, amount: string) {
    const m = await proposeErpBankMatch(await b.clerk(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: await b.movedOut(amount) }], targets: [{ kind: 'OPEN_ITEM', openItemId, amount: `-${amount}` }],
    });
    await approveErpBankMatch(await b.owner(), m.match.id, { expectedVersion: 1 });
}
const liability = async (code: string) => (await createErpAccount(await b.clerk(), b.bookId, { code, label: `Account ${code}`, nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;

test('settling two of three payments drops exactly those two reservations, and no figure counts an item twice on the way', async () => {
    const amounts = ['300.00', '120.00', '75.50'];
    const items = [await b.payable('BILL-1', amounts[0]), await b.payable('BILL-2', amounts[1]), await b.payable('BILL-3', amounts[2])];
    const payee = await b.payee('Alfa EOOD');
    // Only expected.
    expect(figures(await read())).toEqual(['1000.00', '0.00', '1000.00', '495.50', '504.50']);

    // Reserved from the moment a batch holds them, and no longer expected.
    const batch = await b.approved(items.map((id, i) => b.line(id, payee, amounts[i])));
    expect(figures(await read())).toEqual(['1000.00', '495.50', '504.50', '0.00', '504.50']);
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, channel: 'BANK_FILE' });
    expect(figures(await read())).toEqual(['1000.00', '495.50', '504.50', '0.00', '504.50']);
    expect(mainOf(await read())).toMatchObject({ actual: '1000.00', reserved: '495.50', available: '504.50', statement: null });

    await paidByBank(items[0], '300.00');
    expect(figures(await read())).toEqual(['700.00', '195.50', '504.50', '0.00', '504.50']);
    await paidByBank(items[1], '120.00');
    const two = await read();
    expect(figures(two)).toEqual(['580.00', '75.50', '504.50', '0.00', '504.50']);
    expect(busy(two)).toEqual([[payDay(), '75.50', '0.00', '0.00']]);
    expect(mainOf(two)).toMatchObject({ actual: '580.00', reserved: '75.50', available: '504.50', statement: { closing: '580.00', day: payDay() } });

    // The third is refused by the bank: it is not paid, so it is expected again.
    const third = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: batch.id, openItemId: items[2] } });
    expect(third.lineState).toBe('DISPATCHED');
    await recordErpPaymentNotice(await b.clerk(), third.id, { expectedVersion: third.version, state: 'REJECTED', code: 'ACCOUNT_CLOSED', at: new Date().toISOString(), evidenceRef: 'STATUS-1', commandId: cmd() });
    expect(figures(await read())).toEqual(['580.00', '0.00', '580.00', '75.50', '504.50']);
});

test('receivables: overdue, disputed, partly paid and credited, each as it stood on the day', async () => {
    const ctx = await b.clerk();
    const day = '2026-02-10';
    const overdue = await postedInvoice(prisma, ctx, b, 10_000, '2026-01-12', '2026-02-09');
    const atToday = await postedInvoice(prisma, ctx, b, 20_000, '2026-02-02', day);
    await postedInvoice(prisma, ctx, b, 30_000, '2026-02-03', '2026-03-11');
    await postedInvoice(prisma, ctx, b, 40_000, '2026-02-03', '2026-03-12');
    await postedInvoice(prisma, ctx, b, 50_000, '2026-02-11', '2026-02-20');
    const v = await read({ asOf: day });
    expect(v).toMatchObject({ asOf: day, days: 30, throughDay: '2026-03-11', timeZone: 'Europe/Sofia', complete: true, gaps: [] });
    // 20% VAT on each. Issued after the day: not known to it.
    expect(busy(v)).toEqual([[day, '0.00', '360.00', '0.00'], ['2026-03-11', '0.00', '360.00', '0.00']]);
    expect(eurOf(v)).toMatchObject({ overdue: { in: '120.00', out: '0.00' }, beyond: { in: '480.00' } });
    expect(eurOf(v).days).toHaveLength(30);

    await raiseErpOpenItemDispute(ctx, atToday.item.id, { amount: '40.00', disputeCode: 'QUALITY', commandId: cmd() });
    expect(eurOf(await read({ asOf: day }))).toMatchObject({ disputed: { in: '40.00', out: '0.00' }, days: expect.arrayContaining([expect.objectContaining({ day, forecastIn: '320.00' })]) });

    // Money received and not yet applied is a credit: it lowers what is expected.
    const received = cmd();
    await postErpSourceEvent(ctx, b.bookId, {
        eventId: received, sourceSystem: 'TEST_SALES', documentType: 'CREDIT', sourceId: received, revision: 1, effectType: 'CREDIT', subledger: 'RECEIVABLE', entryDate: '2026-02-05',
        lines: [{ accountCode: CODES.revenue, side: 'DEBIT', amount: '150.00' }, { accountCode: CODES.receivable, side: 'CREDIT', amount: '150.00', customerId: b.customerId, documentRef: 'CR-1' }],
    });
    const credited = eurOf(await read({ asOf: day }));
    expect(credited.days[0].forecastIn).toBe('170.00');
    expect(credited.overdue.in).toBe('0.00');

    // Applied on a later day: on the day itself nothing changes, afterwards the
    // overdue invoice is partly paid and the same total is left.
    const credit = await prisma.erpOpenItem.findFirstOrThrow({ where: { tenantId: w.T1, documentRef: 'CR-1' } });
    await allocateErpOpenItems(ctx, b.bookId, { debitItemId: overdue.item.id, creditItemId: credit.id, amount: '50.00', allocationDay: '2026-02-11', commandId: cmd() });
    expect(eurOf(await read({ asOf: day }))).toEqual(credited);
    expect(eurOf(await read({ asOf: '2026-02-11' })).days[0].forecastIn).toBe('170.00');
});

test('a day begins at midnight in Sofia, for the first day, for what is overdue and for a cash voucher', async () => {
    await postedInvoice(prisma, await b.clerk(), b, 10_000, '2026-02-02', '2026-02-10');
    const till = await createErpAccount(await b.clerk(), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const fee = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: CODES.fee } });
    const box = await createErpCashBox(await b.clerk(), b.bookId, { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: till.id, custodianUserId: w.user.owner });
    const tomorrow = async () => reasonOf(proposeErpCashVoucher(await b.clerk(), b.bookId, { commandId: cmd(), cashBoxId: box.id, kind: 'RECEIPT', amount: '1.00', day: '2026-02-11', counterAccountId: fee.id, memo: 'Edge' }));
    at('2026-02-10T21:59:59.999Z');
    const before = await read();
    expect([before.asOf, eurOf(before).days[0].forecastIn, eurOf(before).overdue.in]).toEqual(['2026-02-10', '120.00', '0.00']);
    expect(await reasonOf(read({ asOf: '2026-02-11' }))).toBe('ERP_FORECAST_DAY_FUTURE');
    expect(await tomorrow()).toBe('ERP_CASH_DAY_FUTURE');
    at('2026-02-10T22:00:00.000Z');
    const after = await read();
    expect([after.asOf, eurOf(after).days[0].forecastIn, eurOf(after).overdue.in]).toEqual(['2026-02-11', '120.00', '120.00']);
    expect(await tomorrow()).toBe('resolved');
});

test('bank accounts, cash boxes and currencies are each their own figure', async () => {
    const till = await createErpAccount(await b.clerk(), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const accountOf = async (code: string) => (await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code } })).id;
    const input = { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: till.id, custodianUserId: w.user.controller };
    const old = await createErpCashBox(await b.clerk(), b.bookId, input);
    await closeErpCashBox(await b.owner(), old.id, { expectedVersion: 1 });
    const box = await createErpCashBox(await b.clerk(), b.bookId, input);
    const voucher = async (kind: 'RECEIPT' | 'PAYMENT', amount: string, code: string) => (await proposeErpCashVoucher(await b.clerk(), b.bookId, {
        commandId: cmd(), cashBoxId: box.id, kind, amount, day: '2026-02-05', counterAccountId: await accountOf(code), memo: 'Till money',
    })).voucher;
    await decideErpCashVoucher(await b.owner(), (await voucher('RECEIPT', '80.00', CODES.transit)).id, { expectedVersion: 1, decision: 'APPROVE' });
    await voucher('RECEIPT', '500.00', CODES.transit);
    await voucher('PAYMENT', '30.00', CODES.fee);

    const v = await read({ days: 7 });
    expect(v.holdings.map((h) => [h.kind, h.label, h.currency, h.actual, h.reserved, h.available])).toEqual([
        ['BANK_ACCOUNT', 'Main account', 'EUR', '1000.00', '0.00', '1000.00'], ['BANK_ACCOUNT', 'Dollar account', 'USD', '0.00', '0.00', '0.00'],
        ['CASH_BOX', 'Till', 'EUR', '80.00', '30.00', '50.00'],
    ]);
    expect(v.holdings[2].id).toBe(box.id);
    expect(v.currencies.map((c) => [c.currency, c.actual, c.reserved, c.available, c.days.length])).toEqual([['EUR', '1080.00', '30.00', '1050.00', 7], ['USD', '0.00', '0.00', '0.00', 7]]);
    // A payment waiting for its decision is set aside on the first day; a receipt waiting is not money yet.
    expect(busy(v)).toEqual([[payDay(), '30.00', '0.00', '0.00']]);
    // Before the till had anything.
    expect((await read({ asOf: '2026-02-04' })).holdings[2]).toMatchObject({ actual: '0.00' });
});

test('salaries are one figure without the payroll key, and apart with it; taxes are always listed', async () => {
    await grantRestricted(prisma, w.T1, w.user.clerk, [...TREASURY_KEYS, 'erp.payroll_view']);
    await grantRestricted(prisma, w.T1, w.user.owner, [...TREASURY_KEYS, 'erp.payroll_view']);
    const [taxes, wages] = [await liability('454'), await liability('421')];
    const [first, second, taxDay] = [dayAfter(payDay(), 3), dayAfter(payDay(), 9), dayAfter(payDay(), 5)];
    const ivan = await obligation('PAYROLL', 'Salary Ivan', '311.11', first, wages);
    const maria = await obligation('PAYROLL', 'Salary Maria', '222.22', second, wages);
    const vat = await obligation('TAX', 'VAT November', '64.00', taxDay, taxes);

    const full = await read();
    expect(busy(full)).toEqual([[first, '0.00', '0.00', '311.11'], [taxDay, '0.00', '0.00', '64.00'], [second, '0.00', '0.00', '222.22']]);
    expect(full.obligations.map((o) => [o.id, o.label, o.amount])).toEqual([[ivan.id, 'Salary Ivan', '311.11'], [vat.id, 'VAT November', '64.00'], [maria.id, 'Salary Maria', '222.22']]);
    expect(full.salaries).toEqual({ withheld: false, totals: [{ currency: 'EUR', amount: '533.33' }] });

    const without = async (days?: number) => readErpCashForecast(await b.controller(), b.bookId, { days });
    const one = await without();
    expect(busy(one)).toEqual([[first, '0.00', '0.00', '533.33'], [taxDay, '0.00', '0.00', '64.00']]);
    expect(one.obligations.map((o) => o.label)).toEqual(['VAT November']);
    expect(one.salaries).toEqual({ withheld: true, totals: [{ currency: 'EUR', amount: '533.33', placedOn: first }] });
    // No horizon cuts the total into its parts.
    for (const days of [1, 4, 9, 10, 30]) {
        const said = JSON.stringify(await without(days));
        for (const secret of [ivan.id, maria.id, ivan.payeeId, maria.payeeId, 'Ivan', 'Maria', '311.11', '222.22']) expect(said).not.toContain(secret);
    }

    // What a batch already holds of a salary is reserved and no longer in the total.
    await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: 'PAYROLL', bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(),
        lines: [{ obligationId: maria.id, payeeId: maria.payeeId, amount: '222.22', remittance: 'Salary' }],
    });
    expect((await read()).salaries.totals).toEqual([{ currency: 'EUR', amount: '311.11' }]);
    expect(figures(await read())).toEqual(['1000.00', '222.22', '777.78', '375.11', '402.67']);
});

test('a day in the past still owes the taxes and salaries that were settled after it', async () => {
    await grantRestricted(prisma, w.T1, w.user.clerk, [...TREASURY_KEYS, 'erp.payroll_view']);
    await grantRestricted(prisma, w.T1, w.user.owner, [...TREASURY_KEYS, 'erp.payroll_view']);
    const today = payDay();
    const due = dayAfter(today, 4);
    const settle = async (kind: 'TAX' | 'PAYROLL', o: { id: string; payeeId: string }, amount: string, code: string) => {
        const batch = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
            batchKind: kind, bankAccountId: b.bankAccountId, executionDay: today, commandId: cmd(), lines: [{ obligationId: o.id, payeeId: o.payeeId, amount, remittance: 'Paid' }],
        })).batch;
        const line = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: batch.id } });
        const m = await proposeErpBankMatch(await b.clerk(), b.bookId, {
            commandId: cmd(), movements: [{ movementId: await b.movedOut(amount) }], targets: [{ kind: 'OTHER', accountCode: code, amount: `-${amount}` }],
        });
        await approveErpBankMatch(await b.owner(), m.match.id, { expectedVersion: 1 });
        // What settling writes, without sending the batch.
        await prisma.$transaction([
            prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
            prisma.erpPaymentInstruction.update({ where: { id: line.id }, data: { lineState: 'SETTLED', settledMatchId: m.match.id, settledAt: new Date(), version: line.version + 1 } }),
        ]);
        return dateOf(m.match.id);
    };
    const dateOf = async (matchId: string) => (await prisma.erpBankMatch.findUniqueOrThrow({ where: { id: matchId } })).entryDay.toISOString().slice(0, 10);
    const tax = await obligation('TAX', 'VAT November', '64.00', due, await liability('454'));
    const wage = await obligation('PAYROLL', 'Salary Ivan', '311.11', due, await liability('421'));
    expect(await settle('TAX', tax, '64.00', '454')).toBe(today);
    expect(await settle('PAYROLL', wage, '311.11', '421')).toBe(today);

    expect(busy(await read())).toEqual([]);
    expect((await read()).obligations).toEqual([]);
    const yesterday = await read({ asOf: dayAfter(today, -1) });
    expect(busy(yesterday)).toEqual([[due, '0.00', '0.00', '375.11']]);
    expect(yesterday.obligations.map((o) => [o.label, o.amount]).sort()).toEqual([['Salary Ivan', '311.11'], ['VAT November', '64.00']]);
});

test('a list longer than a forecast reads is said, never presented as the whole', async () => {
    const ctx = await b.clerk();
    for (const due of ['2026-02-12', '2026-02-13', '2026-02-14']) await postedInvoice(prisma, ctx, b, 10_000, '2026-02-02', due);
    await b.payable('BILL-1', '10.00');
    const taxes = await liability('454');
    for (const label of ['One', 'Two']) await obligation('TAX', label, '5.00', payDay(), taxes);
    expect(await read()).toMatchObject({ complete: true, gaps: [] });
    Object.assign(mockCap, { items: 2, obligations: 1 });
    const cut = await read();
    expect(cut).toMatchObject({ complete: false, gaps: ['RECEIVABLES_TRUNCATED', 'OBLIGATIONS_TRUNCATED'] });
    expect(sum(eurOf(cut).days.map((d) => d.forecastIn))).toBe('240.00');
    expect(cut.obligations).toHaveLength(1);
});

test('only a member with the treasury key reads it, in its own workspace, for a day and a length that make sense', async () => {
    expect(await reasonOf(readErpCashForecast(await w.ctxOf(w.T1, 'reader'), b.bookId))).not.toBe('resolved');
    expect(await reasonOf(readErpCashForecast(await w.ctxOf(w.T2, 'owner2'), b.bookId))).toBe('status-404');
    for (const days of [0, 121, 1.5]) expect(await reasonOf(read({ days }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(read({ asOf: '2026-02-30' }))).toBe('ERP_FIELD_INVALID');
    expect((await read({ days: 120 })).currencies[0].days).toHaveLength(120);
    expect(JSON.stringify(await read())).not.toContain(w.T1);
});

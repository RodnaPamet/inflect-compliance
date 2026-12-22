/**
 * An approved amount whose money left outside any payment batch (Inflect
 * Business P21), against the real database with row-level security live: a
 * bank match or a cash voucher on the same account for exactly what is still
 * to pay is pointed out, and refuses nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, grantRestricted } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, TREASURY_KEYS, type PaymentBook } from '../helpers/erp-payment-fixture';
import { createErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { createErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { listErpPayableItems } from '@/app-layer/usecases/erp/payment-payables';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;
let tax = '';
let payeeId = '';

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpout${++n}`);
    await w.setUp();
    b = await paymentBook(prisma, w);
    tax = (await createErpAccount(await b.clerk(), b.bookId, { code: '454', label: 'Tax payable', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    payeeId = (await createErpPayee(await b.clerk(), b.bookId, { payeeKind: 'TAX_AUTHORITY', legalName: 'Tax office', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() })).payee.id;
    await decideErpPayee(await b.owner(), payeeId, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Register' });
});
afterEach(async () => { await w.tearDown(paymentTables(prisma)); });
afterAll(async () => { await prisma.$disconnect(); });

async function owed(sourceKey: string, amount: string): Promise<string> {
    const o = (await createErpPaymentObligation(await b.clerk(), b.bookId, {
        obligationKind: 'TAX', sourceKey, sourceRevision: 1, label: sourceKey, payeeId, ledgerAccountId: tax, amount, currency: 'EUR', dueDay: payDay(), commandId: cmd(),
    })).obligation;
    await decideErpPaymentObligation(await b.owner(), o.id, { expectedVersion: 1, decision: 'APPROVE' });
    return o.id;
}
/** Money that left the bank, booked to the tax account by hand. */
async function booked(amount: string, reference?: string): Promise<string> {
    const { match } = await proposeErpBankMatch(await b.clerk(), b.bookId, {
        commandId: cmd(), movements: [{ movementId: await b.movedOut(amount, reference) }], targets: [{ kind: 'OTHER', accountCode: '454', amount: `-${amount}` }],
    });
    await approveErpBankMatch(await b.owner(), match.id, { expectedVersion: 1 });
    return match.id;
}
const flags = async () => Object.fromEntries((await listErpPaymentObligations(await b.clerk(), b.bookId)).items.map((o) => [o.label, o.paidOutside]));

test('a bank match after the approval for exactly what is left is pointed out, on the amount and where it is put into a batch', async () => {
    // TAX is approved first, so the money below is after one approval and before the other.
    await owed('TAX', '60.00');
    await booked('90.00');
    const vat = await owed('VAT', '90.00');
    // Money that left before the approval is not this amount's, nor is another figure.
    expect(await flags()).toEqual({ VAT: null, TAX: null });
    const match = await booked('90.00');
    const flag = { code: 'BANK_MATCH', day: payDay(), matchId: match, voucherId: null, voucherNumber: null };
    expect(await flags()).toEqual({ VAT: flag, TAX: null });
    const payable = await listErpPayableItems(await b.clerk(), b.bookId, { kind: 'TAX', currency: 'EUR' });
    expect(Object.fromEntries(payable.items.map((i) => [i.label, i.paidOutside]))).toEqual({ VAT: flag, TAX: null });

    // Whoever may not read the bank is told so, and not which match.
    await grantRestricted(prisma, w.T1, w.user.controller, ['erp.treasury_view']);
    expect((await getErpPaymentObligation(await b.controller(), vat)).paidOutside).toEqual({ code: 'BANK_MATCH', day: null, matchId: null, voucherId: null, voucherNumber: null });
    await grantRestricted(prisma, w.T1, w.user.controller, TREASURY_KEYS);

    // It refuses nothing.
    const batch = await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: 'TAX', bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(), lines: [{ obligationId: vat, payeeId, amount: '90.00', remittance: 'VAT' }],
    });
    expect(batch.batch.status).toBe('PREPARED');
});

test('an approved cash payment is pointed out by its number; one nobody approved is not', async () => {
    const vat = await owed('VAT', '45.00');
    const till = await createErpAccount(await b.clerk(), b.bookId, { code: '501', label: 'Till', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    const box = await createErpCashBox(await b.clerk(), b.bookId, { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: till.id, custodianUserId: w.user.owner });
    const transit = (await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code: CODES.transit } })).id;
    const voucher = async (kind: 'RECEIPT' | 'PAYMENT', amount: string, counterAccountId: string) =>
        (await proposeErpCashVoucher(await b.clerk(), b.bookId, { commandId: cmd(), cashBoxId: box.id, kind, amount, day: payDay(), counterAccountId, memo: 'Till money' })).voucher;
    const approve = async (id: string) => decideErpCashVoucher(await b.owner(), id, { expectedVersion: 1, decision: 'APPROVE' });
    await approve((await voucher('RECEIPT', '100.00', transit)).id);
    const paid = await voucher('PAYMENT', '45.00', tax);
    expect((await getErpPaymentObligation(await b.clerk(), vat)).paidOutside).toBeNull();
    await approve(paid.id);
    expect((await getErpPaymentObligation(await b.clerk(), vat)).paidOutside).toEqual({ code: 'CASH_VOUCHER', day: payDay(), matchId: null, voucherId: paid.id, voucherNumber: paid.number });
});

test('a match that settled a payment from a batch is not one from outside', async () => {
    const vat = await owed('VAT', '100.00');
    const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
        batchKind: 'TAX', bankAccountId: b.bankAccountId, executionDay: payDay(), commandId: cmd(), lines: [{ obligationId: vat, payeeId, amount: '50.00', remittance: 'VAT' }],
    })).batch;
    const s = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
    const yes = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string })).batch;
    await releaseErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: yes.version, channel: 'PROVIDER', provider: 'SYNTHETIC' });
    const line = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: draft.id } });
    const match = await booked('50.00', `PAY ${line.endToEndRef}`);
    expect(await prisma.erpPaymentInstruction.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ lineState: 'SETTLED', settledMatchId: match });
    // Half is left, for the same figure the payment had.
    expect(await getErpPaymentObligation(await b.clerk(), vat)).toMatchObject({ paid: '50.00', remaining: '50.00', paidOutside: null });
    const outside = await booked('50.00');
    expect(await getErpPaymentObligation(await b.clerk(), vat)).toMatchObject({ remaining: '50.00', paidOutside: { matchId: outside } });
});

/**
 * PREPARING PAYMENTS (Inflect Business P21.2), against the real database with
 * row-level security live.
 *
 * A batch pays verified accounts what the book owes their holder, never more
 * than is left once every other payment of it is counted, and what it holds
 * is free again when it is edited out or given up.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import {
    cancelErpPaymentBatch, createErpPaymentBatch, editErpPaymentBatch, listErpPaymentBatches, readErpPaymentBatch, type ErpPaymentBatchInput, type ErpPaymentLineInput,
} from '@/app-layer/usecases/erp/payment-batches';
import { submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { listErpPayableItems } from '@/app-layer/usecases/erp/payment-payables';
import { raiseErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { createErpPayee, decideErpPayee, retireErpPayee } from '@/app-layer/usecases/erp/payment-payees';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erppb');
let b: PaymentBook;
let payeeId: string;
let n = 0;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
    payeeId = await b.payee('Paper EOOD');
});
afterAll(async () => {
    await w.tearDown(paymentTables(prisma));
    await prisma.$disconnect();
});

const item = (amount: string) => b.payable(`PB-${++n}`, amount);
const input = (lines: readonly ErpPaymentLineInput[], over: Partial<ErpPaymentBatchInput> = {}): ErpPaymentBatchInput =>
    ({ batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines, commandId: cmd(), ...over });
const create = async (lines: readonly ErpPaymentLineInput[], over: Partial<ErpPaymentBatchInput> = {}) => createErpPaymentBatch(await b.clerk(), b.bookId, input(lines, over));
const daysOn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test('a batch is numbered, shows whom it pays by the tail of the account, and holds what it pays', async () => {
    const [one, two] = [await item('120.50'), await item('80.00')];
    const { batch } = await create([b.line(one, payeeId, '120.50'), b.line(two, payeeId, '30.00')]);
    expect(batch).toMatchObject({
        status: 'PREPARED', revision: 1, version: 1, currency: 'EUR', total: '150.50', lineCount: 2, contentHash: null, linesWithheld: false,
        can: { edit: true, submit: true, cancel: true, approve: false, release: false },
    });
    expect(batch.lines).toMatchObject([{ position: 1, amount: '120.50', state: 'PREPARED' }, { position: 2, amount: '30.00' }]);
    const payee = await prisma.erpPayee.findUniqueOrThrow({ where: { id: payeeId } });
    expect(JSON.stringify(batch)).not.toContain(payee.payeeAccountNumber);
    expect(JSON.stringify(batch)).toContain(payee.payeeAccountTail);
    expect((await create([b.line(two, payeeId, '50.00')])).batch.batchNumber).toBe(batch.batchNumber + 1);
    expect(await reasonOf(create([b.line(two, payeeId, '0.01')]))).toBe('ERP_PAYMENT_EXCEEDS');
});

test('one command makes one batch, sent twice at once; another input under it is refused', async () => {
    const line = b.line(await item('10.00'), payeeId, '10.00');
    const asked = input([line]);
    const [x, y] = await Promise.all([createErpPaymentBatch(await b.clerk(), b.bookId, asked), createErpPaymentBatch(await b.clerk(), b.bookId, asked)]);
    expect(x.batch.id).toBe(y.batch.id);
    expect([x.replayed, y.replayed].sort()).toEqual([false, true]);
    expect(await reasonOf(createErpPaymentBatch(await b.clerk(), b.bookId, { ...asked, lines: [{ ...line, amount: '9.00' }] }))).toBe('ERP_PAYMENT_COMMAND_REUSED');
    expect(await reasonOf(createErpPaymentBatch(await b.owner(), b.bookId, asked))).toBe('ERP_PAYMENT_COMMAND_REUSED');
});

test('the same payable in two batches at once is paid once', async () => {
    const id = await item('100.00');
    const race = await Promise.all([reasonOf(create([b.line(id, payeeId, '60.00')])), reasonOf(create([b.line(id, payeeId, '60.00')]))]);
    expect(race.sort()).toEqual(['ERP_PAYMENT_EXCEEDS', 'resolved'].sort());
    expect(await reasonOf(create([b.line(id, payeeId, '20.00'), b.line(id, payeeId, '20.01')]))).toBe('ERP_PAYMENT_EXCEEDS');
    expect(await reasonOf(create([b.line(id, payeeId, '20.00'), b.line(id, payeeId, '20.00')]))).toBe('resolved');
});

test('only something this book owes that payee, to a verified account, is paid', async () => {
    const id = await item('10.00');
    const waiting = await b.payee('New EOOD', { verify: false });
    expect(await reasonOf(create([b.line(id, waiting, '10.00')]))).toBe('ERP_PAYEE_NOT_VERIFIED');
    expect(await reasonOf(create([b.line(waiting, payeeId, '10.00')]))).toBe('ERP_PAYMENT_ITEM_INVALID');
    expect(await reasonOf(create([{ obligationId: id, payeeId, amount: '10.00', remittance: 'x' }]))).toBe('ERP_PAYMENT_ITEM_INVALID');
    expect(await reasonOf(create([{ ...b.line(id, payeeId, '10.00'), obligationId: id }]))).toBe('ERP_PAYMENT_ITEM_INVALID');
    // An account of another supplier is not paid for this one's bill.
    const stranger = await createErpPayee(await b.clerk(), b.bookId, { payeeKind: 'SUPPLIER', supplierId: (await createErpSupplier(await b.clerk(), { legalName: 'Stranger EOOD', countryCode: 'BG' })).id, legalName: 'Stranger EOOD', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
    await decideErpPayee(await b.owner(), stranger.payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'CALL-2' });
    expect(await reasonOf(create([b.line(id, stranger.payee.id, '10.00')]))).toBe('ERP_PAYMENT_ITEM_INVALID');
    for (const [amount, reason] of [['0', 'ERP_AMOUNT_PRECISION'], ['-1.00', 'ERP_AMOUNT_PRECISION'], ['1.001', 'ERP_AMOUNT_PRECISION']]) {
        expect(await reasonOf(create([b.line(id, payeeId, amount)]))).toBe(reason);
    }
    expect(await reasonOf(create([]))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(create([{ ...b.line(id, payeeId, '1.00'), remittance: '\u0000' }]))).toBe('ERP_FIELD_INVALID');
});

test('a day is from today to a year ahead', async () => {
    const line = b.line(await item('10.00'), payeeId, '10.00');
    expect(await reasonOf(create([line], { executionDay: daysOn(-2) }))).toBe('ERP_PAYMENT_DAY_PAST');
    expect(await reasonOf(create([line], { executionDay: daysOn(400) }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(create([line], { executionDay: '2027-02-30' }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(create([line], { executionDay: daysOn(300) }))).toBe('resolved');
});

test('an edit keeps the payments asked for again, withdraws the rest and frees what they held', async () => {
    const [one, two] = [await item('40.00'), await item('60.00')];
    const [a, c] = [b.line(one, payeeId, '40.00'), b.line(two, payeeId, '60.00')];
    const { batch } = await create([a, c]);
    const kept = batch.lines?.[0];
    const day = daysOn(5);
    const edited = (await editErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: 1, executionDay: day, lines: [a, b.line(two, payeeId, '25.00')] })).batch;
    expect(edited).toMatchObject({ revision: 2, version: 2, total: '65.00', lineCount: 2, executionDay: day, preparedByUserIds: [w.user.clerk, w.user.owner] });
    expect(edited.lines?.map((l) => [l.position, l.amount])).toEqual([[1, '40.00'], [3, '25.00']]);
    expect(edited.lines?.[0]).toMatchObject({ id: kept?.id, endToEndRef: kept?.endToEndRef });
    expect(await reasonOf(create([b.line(two, payeeId, '35.00')]))).toBe('resolved');
    expect(await reasonOf(editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 1, lines: [a] }))).toBe('ERP_STALE_VERSION');
    // Refused, nothing of it stays.
    expect(await reasonOf(editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 2, lines: [a, c] }))).toBe('ERP_PAYMENT_EXCEEDS');
    expect(await readErpPaymentBatch(await b.clerk(), batch.id)).toMatchObject({ version: 2, total: '65.00' });
    const race = await Promise.all([a, b.line(two, payeeId, '5.00')].map(async (l) => reasonOf(editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 2, lines: [l] }))));
    expect(race.sort()).toEqual(['ERP_STALE_VERSION', 'resolved'].sort());
});

test('a cancelled batch is final, keeps what it was and frees what it held', async () => {
    const id = await item('70.00');
    const { batch } = await create([b.line(id, payeeId, '70.00')]);
    const gone = await cancelErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' });
    expect(gone).toMatchObject({ replayed: false, batch: { status: 'CANCELLED', cancelCode: 'NOT_NEEDED', total: '70.00', lines: [{ state: 'WITHDRAWN', amount: '70.00' }], can: { edit: false, submit: false, cancel: false } } });
    expect(await cancelErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' })).toMatchObject({ replayed: true, batch: { version: 2 } });
    expect(await reasonOf(editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 2, lines: [b.line(id, payeeId, '1.00')] }))).toBe('ERP_PAYMENT_BATCH_STATE');
    expect(await reasonOf(submitErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: 2 }))).toBe('ERP_PAYMENT_BATCH_STATE');
    expect(await reasonOf(create([b.line(id, payeeId, '70.00')]))).toBe('resolved');
});

test('another workspace, a reader without the treasury key and an API key reach none of it', async () => {
    const { batch } = await create([b.line(await item('5.00'), payeeId, '5.00')]);
    const abroad = await w.ctxOf(w.T2, 'owner2');
    await expect(readErpPaymentBatch(abroad, batch.id)).rejects.toMatchObject({ status: 404 });
    await expect(listErpPaymentBatches(abroad, b.bookId)).rejects.toMatchObject({ status: 404 });
    await expect(listErpPayableItems(abroad, b.bookId, { currency: 'EUR', kind: 'SUPPLIER' })).rejects.toMatchObject({ status: 404 });
    await expect(createErpPaymentBatch(abroad, b.bookId, input([b.line(await item('5.00'), payeeId, '5.00')]))).rejects.toMatchObject({ status: 404 });
    await expect(cancelErpPaymentBatch(abroad, batch.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' })).rejects.toMatchObject({ status: 404 });
    const reader = await w.ctxOf(w.T1, 'reader');
    await expect(readErpPaymentBatch(reader, batch.id)).rejects.toMatchObject({ status: 403 });
    await expect(listErpPayableItems(reader, b.bookId, { currency: 'EUR', kind: 'SUPPLIER' })).rejects.toMatchObject({ status: 403 });
    const key = { ...(await b.clerk()), apiKeyId: 'key-1' };
    await expect(createErpPaymentBatch(key, b.bookId, input([b.line(await item('5.00'), payeeId, '5.00')]))).rejects.toMatchObject({ status: 403 });
    await expect(cancelErpPaymentBatch(key, batch.id, { expectedVersion: 1, cancelCode: 'NOT_NEEDED' })).rejects.toMatchObject({ status: 403 });
});

test('the list is newest first, a page at a time, narrowed by status', async () => {
    const first = await listErpPaymentBatches(await b.clerk(), b.bookId, { limit: 2 });
    const next = await listErpPaymentBatches(await b.clerk(), b.bookId, { limit: 2, cursor: first.nextCursor as string });
    const numbers = [...first.items, ...next.items].map((i) => i.batchNumber);
    expect(numbers).toEqual([...numbers].sort((x, y) => y - x));
    expect(new Set(numbers).size).toBe(4);
    const cancelled = await listErpPaymentBatches(await b.clerk(), b.bookId, { status: 'CANCELLED' });
    expect(cancelled.items.length).toBeGreaterThan(0);
    expect(cancelled.items.every((i) => i.status === 'CANCELLED')).toBe(true);
});

describe('what may be paid', () => {
    const payables = async (q: { limit?: number; cursor?: string; currency?: string } = {}) => listErpPayableItems(await b.clerk(), b.bookId, { currency: 'EUR', kind: 'SUPPLIER', ...q });
    const every = async () => {
        const out = [];
        for (let cursor: string | undefined; ;) {
            const page = await payables({ limit: 3, cursor });
            out.push(...page.items);
            if (!page.nextCursor) return out;
            cursor = page.nextCursor;
        }
    };

    test('each item says what is due, in payments and left, the verified accounts it may go to and whether it is disputed', async () => {
        const id = await item('90.00');
        await create([b.line(id, payeeId, '30.00')]);
        const spare = await b.payee('Paper EOOD second account');
        await b.payee('Paper EOOD unverified', { verify: false });
        await raiseErpOpenItemDispute(await b.clerk(), id, { disputeCode: 'QUANTITY', amount: '10.00', commandId: cmd() });
        const row = (await every()).find((i) => i.itemId === id);
        expect(row).toMatchObject({ itemKind: 'OPEN_ITEM', due: '90.00', inPayments: '30.00', remaining: '60.00', disputed: true, failed: [] });
        expect(row?.payees.map((p) => p.id).sort()).toEqual([payeeId, spare].sort());
        const payee = await prisma.erpPayee.findUniqueOrThrow({ where: { id: spare } });
        expect(JSON.stringify(row)).not.toContain(payee.payeeAccountNumber);
        await retireErpPayee(await b.clerk(), spare, { expectedVersion: payee.version, retireCode: 'NO_LONGER_PAID' });
        expect((await every()).find((i) => i.itemId === id)?.payees.map((p) => p.id)).toEqual([payeeId]);
    });

    test('settled items are left out and never fill a page; another currency has its own', async () => {
        const [paid, open] = [await item('11.00'), await item('12.00')];
        await b.matched(await b.movedOut('11.00'), [{ openItemId: paid, amount: '11.00' }]);
        const all = await every();
        expect(all.some((i) => i.itemId === paid)).toBe(false);
        expect(all.filter((i) => i.itemId === open)).toHaveLength(1);
        expect(new Set(all.map((i) => i.itemId)).size).toBe(all.length);
        expect((await payables({ currency: 'USD' })).items).toEqual([]);
        expect(await reasonOf(payables({ currency: 'eur' }))).toBe('ERP_FIELD_INVALID');
    });

    test('a payment that failed frees its amount, is named beside its item and is made again once', async () => {
        const [id, other] = [await item('33.00'), await item('33.00')];
        const { batch } = await create([b.line(id, payeeId, '33.00')]);
        const failedId = batch.lines?.[0].id as string;
        expect(await reasonOf(create([b.line(id, payeeId, '33.00', failedId)]))).toBe('ERP_PAYMENT_RETRY_INVALID');
        // The bank's answer is another suite's; here the payment has failed.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.$executeRawUnsafe('UPDATE "ErpPaymentInstruction" SET "lineState" = \'REJECTED\', "stateCode" = \'ACCOUNT_CLOSED\' WHERE "id" = $1', failedId);
        });
        const row = async () => (await every()).find((i) => i.itemId === id);
        expect(await row()).toMatchObject({ inPayments: '0.00', remaining: '33.00', failed: [{ instructionId: failedId, amount: '33.00', state: 'REJECTED', stateCode: 'ACCOUNT_CLOSED' }] });
        expect(await reasonOf(create([b.line(other, payeeId, '33.00', failedId)]))).toBe('ERP_PAYMENT_RETRY_INVALID');
        const again = await Promise.all([reasonOf(create([b.line(id, payeeId, '10.00', failedId)])), reasonOf(create([b.line(id, payeeId, '10.00', failedId)]))]);
        expect(again.sort()).toEqual(['ERP_PAYMENT_RETRY_INVALID', 'resolved'].sort());
        expect(await row()).toMatchObject({ inPayments: '10.00', remaining: '23.00', failed: [] });
    });
});

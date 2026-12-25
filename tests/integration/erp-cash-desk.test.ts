/**
 * Cash boxes, cash vouchers and drawer counts (Inflect Business P21), against
 * the real database with row-level security live.
 *
 * A drawer moves only by a posted journal, every voucher is decided by
 * somebody who did not record it, a drawer is counted and reviewed by people
 * who do not keep it, and no payment takes a box below nothing on any day.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, CODES, grantRestricted, type BankBook } from '../helpers/erp-bank-fixture';
import { changeErpCashBoxCustodian, closeErpCashBox, createErpCashBox, getErpCashBox, listErpCashBoxes } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, getErpCashVoucher, listErpCashVouchers, proposeErpCashVoucher, type ErpCashVoucherInput } from '@/app-layer/usecases/erp/cash-vouchers';
import { getErpCashCount, listErpCashCounts, recordErpCashCount, reviewErpCashCount } from '@/app-layer/usecases/erp/cash-counts';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { draftErpJournal, postErpJournal, postErpSourceEvent, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: BankBook;
let box: Awaited<ReturnType<typeof createErpCashBox>>;
let acct: Record<string, string>;

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
/** Keeps the drawer. */
const keeper = () => w.ctxOf(w.T1, 'controller');

beforeEach(async () => {
    w = ledgerWorld(prisma, `erpcd${++n}`);
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.bank_view', 'erp.treasury_view']);
    await grantRestricted(prisma, w.T2, w.user.owner2, ['erp.bank_view', 'erp.treasury_view']);
    const make = async (code: string, nature: 'DEBIT' | 'CREDIT') =>
        createErpAccount(await clerk(), b.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01' });
    acct = {};
    for (const [code, nature] of [['501', 'DEBIT'], ['5012', 'DEBIT'], ['699', 'DEBIT']] as const) acct[code] = (await make(code, nature)).id;
    const all = await prisma.erpAccount.findMany({ where: { tenantId: w.T1 }, select: { id: true, code: true } });
    for (const a of all) acct[a.code] = a.id;
    box = await createErpCashBox(await clerk(), b.bookId, { boxLabel: 'Front desk', currency: 'EUR', ledgerAccountId: acct['501'], custodianUserId: w.user.controller });
});
afterEach(async () => {
    await w.tearDown([
        (q) => prisma.erpCashCount.deleteMany(q), (q) => prisma.erpCashVoucher.deleteMany(q), (q) => prisma.erpCashBox.deleteMany(q), ...bankTables(prisma),
    ]);
});
afterAll(async () => { await prisma.$disconnect(); });

const input = (kind: 'RECEIPT' | 'PAYMENT', amount: string, day = '2026-02-10', more: Partial<ErpCashVoucherInput> = {}): ErpCashVoucherInput =>
    ({ commandId: cmd(), cashBoxId: box.id, kind, amount, day, counterAccountId: acct[kind === 'RECEIPT' ? CODES.transit : CODES.fee], memo: 'Desk money', ...more });
const propose = async (...a: Parameters<typeof input>) => (await proposeErpCashVoucher(await clerk(), b.bookId, input(...a))).voucher;
const approve = async (id: string) => decideErpCashVoucher(await owner(), id, { expectedVersion: 1, decision: 'APPROVE' });
const moved = async (...a: Parameters<typeof input>) => (await approve((await propose(...a)).id)).voucher;
const held = async () => (await getErpCashBox(await clerk(), box.id)).balance;
const count = async (denominations: { value: string; pieces: number }[], countDay = '2026-02-10') =>
    (await recordErpCashCount(await clerk(), b.bookId, { commandId: cmd(), cashBoxId: box.id, countDay, denominations })).count;
async function closing(code: string): Promise<string> {
    const [eur] = (await getErpTrialBalance(await clerk(), b.bookId)).currencies;
    expect(eur.balanced).toBe(true);
    const row = eur.rows.find((r) => r.code === code);
    return row ? `${row.closingDebit}/${row.closingCredit}` : '0.00/0.00';
}
const denied = (entityId: string) => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId } });

describe('cash boxes', () => {
    test('a box stands for one cash account, in the book\'s currency, kept by an active member', async () => {
        expect(box).toMatchObject({ label: 'Front desk', ledgerAccountCode: '501', status: 'ACTIVE', balance: '0.00', custodianUserId: w.user.controller, version: 1 });
        const open = async (more: Partial<Parameters<typeof createErpCashBox>[2]>) =>
            reasonOf(createErpCashBox(await clerk(), b.bookId, { boxLabel: 'Second', currency: 'EUR', ledgerAccountId: acct['5012'], custodianUserId: w.user.owner, ...more }));
        expect(await open({ ledgerAccountId: acct['501'] })).toBe('ERP_CASH_BOX_EXISTS');
        expect(await open({ ledgerAccountId: acct[CODES.bank] })).toBe('ERP_CASH_LEDGER_ACCOUNT');
        expect(await open({ ledgerAccountId: acct[CODES.revenue] })).toBe('ERP_CASH_LEDGER_ACCOUNT');
        expect(await open({ currency: 'USD' })).toBe('ERP_CASH_BOX_CURRENCY');
        expect(await open({ custodianUserId: w.user.owner2 })).toBe('ERP_CASH_CUSTODIAN');
        expect(await open({})).toBe('resolved');
        expect((await listErpCashBoxes(await owner(), b.bookId)).items).toHaveLength(2);
    });

    test('a custodian changes once for one version, and a box closes only empty with nothing waiting', async () => {
        const other = await changeErpCashBoxCustodian(await clerk(), box.id, { expectedVersion: 1, custodianUserId: w.user.owner });
        expect(other).toMatchObject({ replayed: false, cashBox: { custodianUserId: w.user.owner, version: 2 } });
        expect(await changeErpCashBoxCustodian(await clerk(), box.id, { expectedVersion: 1, custodianUserId: w.user.owner })).toMatchObject({ replayed: true, cashBox: { version: 2 } });
        expect(await reasonOf(changeErpCashBoxCustodian(await clerk(), box.id, { expectedVersion: 1, custodianUserId: w.user.controller }))).toBe('ERP_STALE_VERSION');

        const waiting = await propose('RECEIPT', '20.00');
        expect(await reasonOf(closeErpCashBox(await owner(), box.id, { expectedVersion: 2 }))).toBe('ERP_CASH_BOX_BUSY');
        await approve(waiting.id);
        expect(await reasonOf(closeErpCashBox(await owner(), box.id, { expectedVersion: 2 }))).toBe('ERP_CASH_BOX_NOT_EMPTY');
        await moved('PAYMENT', '20.00');
        expect(await closeErpCashBox(await owner(), box.id, { expectedVersion: 2 })).toMatchObject({ cashBox: { status: 'CLOSED' } });
        expect(await reasonOf(propose('RECEIPT', '5.00'))).toBe('ERP_CASH_BOX_CLOSED');
        expect((await listErpCashBoxes(await owner(), b.bookId)).items).toEqual([]);
        expect((await listErpCashBoxes(await owner(), b.bookId, { includeClosed: true })).items).toHaveLength(1);
    });

    test('neither keeper hands a box on, and the database holds that too', async () => {
        const hand = async (who: () => ReturnType<typeof clerk>, to: string) => reasonOf(changeErpCashBoxCustodian(await who(), box.id, { expectedVersion: 1, custodianUserId: to }));
        expect(await hand(keeper, w.user.clerk)).toBe('ERP_CASH_HANDOVER_OWN');
        expect(await hand(owner, w.user.owner)).toBe('ERP_CASH_HANDOVER_OWN');
        expect(await denied(box.id)).toBe(2);
        expect((await getErpCashBox(await keeper(), box.id)).can.changeCustodian).toBe(false);
        expect((await getErpCashBox(await clerk(), box.id)).can.changeCustodian).toBe(true);
        const raw = (data: Record<string, unknown>) => prisma.erpCashBox.update({ where: { id: box.id }, data: { version: 2, ...data } });
        const to = { custodianUserId: w.user.clerk, previousCustodianUserId: w.user.controller, custodianSince: new Date() };
        await expect(raw({ ...to, custodianChangedByUserId: w.user.controller })).rejects.toThrow('ERP_CASH_COUNT_NOT_INDEPENDENT');
        await expect(raw({ ...to, custodianChangedByUserId: w.user.clerk })).rejects.toThrow('ERP_CASH_COUNT_NOT_INDEPENDENT');
        await expect(raw({ custodianUserId: w.user.clerk })).rejects.toThrow('ERP_CASH_BOX_FIXED');
        await expect(raw({ previousCustodianUserId: w.user.owner })).rejects.toThrow('ERP_CASH_BOX_FIXED');
        expect(await hand(owner, w.user.clerk)).toBe('resolved');
        expect(await prisma.erpCashBox.findUniqueOrThrow({ where: { id: box.id } })).toMatchObject({
            custodianUserId: w.user.clerk, previousCustodianUserId: w.user.controller, custodianChangedByUserId: w.user.owner, version: 2,
        });
    });

    test('another workspace sees and moves nothing of it', async () => {
        const stranger = await w.ctxOf(w.T2, 'owner2');
        const v = await propose('RECEIPT', '10.00');
        const c = await count([{ value: '5', pieces: 0 }]);
        for (const p of [
            getErpCashBox(stranger, box.id), listErpCashBoxes(stranger, b.bookId), closeErpCashBox(stranger, box.id, { expectedVersion: 1 }), getErpCashVoucher(stranger, v.id),
            decideErpCashVoucher(stranger, v.id, { expectedVersion: 1, decision: 'APPROVE' }), getErpCashCount(stranger, c.id),
            reviewErpCashCount(stranger, c.id, { expectedVersion: 1, decision: 'ACCEPT' }), proposeErpCashVoucher(stranger, b.bookId, input('RECEIPT', '1.00')),
            recordErpCashCount(stranger, b.bookId, { commandId: cmd(), cashBoxId: box.id, countDay: '2026-02-10', denominations: [{ value: '5', pieces: 0 }] }),
        ]) expect(await reasonOf(p)).toBe('status-404');
        expect(await reasonOf(getErpCashBox(await w.ctxOf(w.T1, 'reader'), box.id))).not.toBe('resolved');
        expect((await getErpCashVoucher(await clerk(), v.id)).status).toBe('PROPOSED');
    });
});

describe('a drawer\'s ledger account', () => {
    const lines = (cash: string) => [
        { accountCode: CODES.fee, side: 'DEBIT' as const, amount: '10.00' }, { accountCode: cash, side: 'CREDIT' as const, amount: '10.00' },
    ];
    const draft = async (cash: string) => draftErpJournal(await clerk(), b.bookId, { commandId: cmd(), entryDate: '2026-02-10', lines: lines(cash) });
    const event = async (sourceSystem: string) => reasonOf(postErpSourceEvent(await clerk(), b.bookId, {
        eventId: cmd(), sourceSystem, documentType: 'NOTE', sourceId: cmd(), revision: 1, effectType: 'POSTING', entryDate: '2026-02-10', lines: lines('501'),
    }));

    test('no manual journal is written on it, and one written before the box opened is not posted', async () => {
        expect(await reasonOf(draft('501'))).toBe('ERP_CASH_BOX_ACCOUNT');
        const early = await draft('5012');
        const till = await createErpCashBox(await clerk(), b.bookId, { boxLabel: 'Till', currency: 'EUR', ledgerAccountId: acct['5012'], custodianUserId: w.user.controller });
        expect(await reasonOf(postErpJournal(await clerk(), early.id, { expectedVersion: 1 }))).toBe('ERP_CASH_BOX_ACCOUNT');
        await expect(prisma.erpJournal.update({ where: { id: early.id }, data: { status: 'POSTED', version: 2 } })).rejects.toThrow('ERP_CASH_BOX_ACCOUNT');
        expect((await getErpCashBox(await clerk(), till.id)).balance).toBe('0.00');
        await closeErpCashBox(await clerk(), till.id, { expectedVersion: 1 });
        expect(await postErpJournal(await clerk(), early.id, { expectedVersion: 1 })).toMatchObject({ status: 'POSTED' });
    });

    test('a document one person posts does not reach it either, and a bank match does', async () => {
        expect(await event('ERP_BILLS')).toBe('ERP_CASH_BOX_ACCOUNT');
        expect(await held()).toBe('0.00');
        expect(await event('ERP_BANK')).toBe('resolved');
        expect(await held()).toBe('-10.00');
    });
});

describe('cash vouchers', () => {
    test('a voucher\'s journal is not reversed on its own: the opposite voucher is recorded', async () => {
        const v = await moved('RECEIPT', '40.00');
        expect(await reasonOf(reverseErpJournal(await clerk(), v.journalId as string, { commandId: cmd(), entryDate: '2026-02-11' }))).toBe('ERP_CASH_JOURNAL_REVERSAL');
        expect(await held()).toBe('40.00');
        await moved('PAYMENT', '40.00', '2026-02-11');
        expect(await held()).toBe('0.00');
    });

    test('a receipt and a payment post one journal each when somebody else approves them, and neither is a fiscal receipt', async () => {
        const v = await propose('RECEIPT', '100.00', '2026-02-10', { fiscalReceiptRef: '  0012345 ', documentRef: 'R-1' });
        expect(v).toMatchObject({ number: 1, status: 'PROPOSED', journalId: null, fiscalReceipt: { isFiscalReceipt: false, typedReference: '0012345' } });
        expect(await held()).toBe('0.00');
        expect((await getErpCashVoucher(await owner(), v.id)).drawer).toEqual({ heldOnDay: '0.00', afterwards: '100.00', short: false });
        expect(await approve(v.id)).toMatchObject({ replayed: false, voucher: { status: 'APPROVED', decidedByUserId: w.user.owner, version: 2 } });
        expect(await approve(v.id)).toMatchObject({ replayed: true, voucher: { version: 2 } });
        await moved('PAYMENT', '30.50');
        expect(await held()).toBe('69.50');
        expect([await closing('501'), await closing(CODES.transit), await closing(CODES.fee)]).toEqual(['69.50/0.00', '0.00/100.00', '30.50/0.00']);
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceSystem: 'ERP_CASH' } })).toBe(2);
        expect((await listErpCashVouchers(await clerk(), b.bookId, { status: 'APPROVED', limit: 1 }))).toMatchObject({ items: [{ number: 2, kind: 'PAYMENT' }], nextCursor: expect.any(String) });
    });

    test('nobody decides their own voucher, and the database holds that too', async () => {
        const mine = (await proposeErpCashVoucher(await owner(), b.bookId, input('RECEIPT', '10.00'))).voucher;
        expect(await reasonOf(decideErpCashVoucher(await owner(), mine.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_PAYMENT_SELF_APPROVAL');
        expect(await denied(mine.id)).toBe(1);
        expect(await reasonOf(decideErpCashVoucher(await clerk(), mine.id, { expectedVersion: 1, decision: 'APPROVE' }))).not.toBe('resolved');
        await expect(prisma.erpCashVoucher.update({
            where: { id: mine.id }, data: { voucherStatus: 'REJECTED', voucherRejectCode: 'OTHER', decidedByUserId: w.user.owner, decidedAt: new Date(), version: 2 },
        })).rejects.toThrow();
        expect(await held()).toBe('0.00');
    });

    test('a command answers once, for one input', async () => {
        const one = input('RECEIPT', '10.00');
        const ctx = await clerk();
        const both = await Promise.all([proposeErpCashVoucher(ctx, b.bookId, one), proposeErpCashVoucher(ctx, b.bookId, one)]);
        expect(new Set(both.map((r) => r.voucher.id)).size).toBe(1);
        expect(both.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(await reasonOf(proposeErpCashVoucher(ctx, b.bookId, { ...one, amount: '11.00' }))).toBe('ERP_COMMAND_REUSED');
        expect(await prisma.erpCashVoucher.count({ where: { tenantId: w.T1 } })).toBe(1);
    });

    test('two approvers at once post one journal, and the slower one is told', async () => {
        const v = await propose('RECEIPT', '10.00');
        const [a, c] = [await owner(), await keeper()];
        const out = await Promise.all([a, c].map((ctx) => reasonOf(decideErpCashVoucher(ctx, v.id, { expectedVersion: 1, decision: 'APPROVE' }))));
        expect(out.sort()).toEqual(['ERP_CASH_VOUCHER_DECIDED', 'resolved']);
        expect(await held()).toBe('10.00');
        expect(await reasonOf(decideErpCashVoucher(a, v.id, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'OTHER' }))).toBe('ERP_CASH_VOUCHER_DECIDED');
    });

    test('no payment leaves a drawer short on its day or a later one, also when two are approved at once', async () => {
        await moved('RECEIPT', '100.00', '2026-02-10');
        await moved('PAYMENT', '60.00', '2026-02-20');
        const early = await propose('PAYMENT', '50.00', '2026-02-12');
        expect(await reasonOf(approve(early.id))).toBe('ERP_CASH_BOX_SHORT');
        expect((await getErpCashVoucher(await owner(), early.id)).status).toBe('PROPOSED');
        const before = await propose('PAYMENT', '5.00', '2026-02-09');
        expect((await getErpCashVoucher(await owner(), before.id)).drawer).toMatchObject({ short: true });
        expect(await reasonOf(approve(before.id))).toBe('ERP_CASH_BOX_SHORT');

        const pair = [await propose('PAYMENT', '30.00', '2026-02-25'), await propose('PAYMENT', '30.00', '2026-02-25')];
        const [a, c] = [await owner(), await keeper()];
        const out = await Promise.all([decideErpCashVoucher(a, pair[0].id, { expectedVersion: 1, decision: 'APPROVE' }), decideErpCashVoucher(c, pair[1].id, { expectedVersion: 1, decision: 'APPROVE' })].map(reasonOf));
        expect(out.sort()).toEqual(['ERP_CASH_BOX_SHORT', 'resolved']);
        expect(await held()).toBe('10.00');
    });

    test('a rejection says why and posts nothing', async () => {
        const v = await propose('PAYMENT', '10.00');
        const no = { expectedVersion: 1, decision: 'REJECT' as const, rejectCode: 'NEEDS_EVIDENCE' };
        expect(await reasonOf(decideErpCashVoucher(await owner(), v.id, { ...no, rejectCode: 'BECAUSE' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(decideErpCashVoucher(await owner(), v.id, { ...no, expectedVersion: 4 }))).toBe('ERP_STALE_VERSION');
        expect(await decideErpCashVoucher(await owner(), v.id, no)).toMatchObject({ voucher: { status: 'REJECTED', rejectCode: 'NEEDS_EVIDENCE', journalId: null } });
        expect(await decideErpCashVoucher(await owner(), v.id, no)).toMatchObject({ replayed: true });
        expect(await reasonOf(approve(v.id))).toBe('ERP_CASH_VOUCHER_DECIDED');
    });

    test('the day, the amount and the other account are held to the books', async () => {
        const tried = async (...a: Parameters<typeof input>) => reasonOf(proposeErpCashVoucher(await clerk(), b.bookId, input(...a)));
        expect(await tried('RECEIPT', '10.00', '2099-01-01')).toBe('ERP_CASH_DAY_FUTURE');
        expect(await tried('RECEIPT', '10.00', '2025-12-31')).toBe('ERP_PERIOD_NOT_OPEN');
        expect(await tried('RECEIPT', '10.00', '2026-02-30')).toBe('ERP_FIELD_INVALID');
        for (const bad of ['0', '-1', '1.005', '1e3']) expect(await tried('RECEIPT', bad)).toBe('ERP_AMOUNT_PRECISION');
        for (const code of [CODES.payable, CODES.receivable, CODES.bank, CODES.vat, '501']) expect(await tried('PAYMENT', '1.00', '2026-02-10', { counterAccountId: acct[code] })).toBe('ERP_CASH_COUNTER_ACCOUNT');
        expect(await tried('PAYMENT', '1.00', '2026-02-10', { counterAccountId: 'nope' })).toBe('ERP_ACCOUNT_UNKNOWN');
        expect(await tried('PAYMENT', '1.00', '2026-02-10', { memo: '   ' })).toBe('ERP_FIELD_INVALID');
        expect(await prisma.erpCashVoucher.count({ where: { tenantId: w.T1 } })).toBe(0);
    });
});

describe('drawer counts', () => {
    beforeEach(async () => { await moved('RECEIPT', '100.00'); });

    test('the custodian neither counts nor reviews, and the database holds that too', async () => {
        const five = [{ value: '5', pieces: 20 }];
        expect(await reasonOf(recordErpCashCount(await keeper(), b.bookId, { commandId: cmd(), cashBoxId: box.id, countDay: '2026-02-10', denominations: five }))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');
        expect(await denied(box.id)).toBe(1);
        const c = await count(five);
        expect(await reasonOf(reviewErpCashCount(await keeper(), c.id, { expectedVersion: 1, decision: 'ACCEPT' }))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');
        await expect(prisma.erpCashCount.update({
            where: { id: c.id }, data: { countStatus: 'ACCEPTED', reviewedByUserId: w.user.controller, reviewedAt: new Date(), version: 2 },
        })).rejects.toThrow();
        expect((await getErpCashCount(await clerk(), c.id)).status).toBe('COUNTED');
    });

    test('whoever kept the drawer on the day or since neither counts nor reviews it', async () => {
        const five = { cashBoxId: box.id, countDay: '2026-02-10', denominations: [{ value: '5', pieces: 20 }] };
        await changeErpCashBoxCustodian(await clerk(), box.id, { expectedVersion: 1, custodianUserId: w.user.owner });
        expect((await getErpCashBox(await keeper(), box.id)).can.count).toBe(false);
        expect(await reasonOf(recordErpCashCount(await keeper(), b.bookId, { commandId: cmd(), ...five }))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');
        const c = await count(five.denominations);
        expect(c.viewerKeptIt).toBe(false);
        expect(await prisma.erpCashCount.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ keeperUserId: w.user.owner });
        expect(await getErpCashCount(await keeper(), c.id)).toMatchObject({ viewerKeptIt: true, can: { review: false } });
        expect(await reasonOf(reviewErpCashCount(await keeper(), c.id, { expectedVersion: 1, decision: 'ACCEPT' }))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');
        await expect(prisma.erpCashCount.update({
            where: { id: c.id }, data: { countStatus: 'ACCEPTED', reviewedByUserId: w.user.controller, reviewedAt: new Date(), version: 2 },
        })).rejects.toThrow('ERP_CASH_COUNT_NOT_INDEPENDENT');
        const { id: copied, ...row } = await prisma.erpCashCount.findUniqueOrThrow({ where: { id: c.id } });
        expect(copied).toBe(c.id);
        await reviewErpCashCount(await clerk(), c.id, { expectedVersion: 1, decision: 'ACCEPT' });
        await expect(prisma.erpCashCount.create({
            data: { ...row, denominationsJson: row.denominationsJson as object[], commandId: cmd(), countedByUserId: w.user.controller },
        })).rejects.toThrow('ERP_CASH_COUNT_NOT_INDEPENDENT');
    });

    test('a review is offered only to somebody the review admits', async () => {
        const c = await count([{ value: '50', pieces: 1 }]);
        const approver = await owner();
        const only = { ...approver, appPermissions: { ...approver.appPermissions, erp_accounting: { ...approver.appPermissions.erp_accounting, accounting_manage: false } } };
        expect((await getErpCashCount(approver, c.id)).can.review).toBe(true);
        expect((await getErpCashCount(only, c.id)).can.review).toBe(false);
        expect(await reasonOf(reviewErpCashCount(only, c.id, { expectedVersion: 1, decision: 'RECOUNT' }))).not.toBe('resolved');
    });

    test('a count that agrees is accepted by whoever counted, and posts nothing', async () => {
        const c = await count([{ value: '50', pieces: 1 }, { value: '20', pieces: 2 }, { value: '10', pieces: 1 }]);
        expect(c).toMatchObject({ counted: '100.00', expected: '100.00', variance: '0.00', hasVariance: false, can: { review: true } });
        expect(await reasonOf(reviewErpCashCount(await clerk(), c.id, { expectedVersion: 1, decision: 'ACCEPT', varianceCode: 'OTHER' }))).toBe('ERP_FIELD_INVALID');
        expect(await reviewErpCashCount(await clerk(), c.id, { expectedVersion: 1, decision: 'ACCEPT' })).toMatchObject({ count: { status: 'ACCEPTED', journalId: null, version: 2 } });
        expect(await reviewErpCashCount(await clerk(), c.id, { expectedVersion: 1, decision: 'ACCEPT' })).toMatchObject({ replayed: true });
    });

    test('missing money posts to the account a second person names, once, and the drawer then agrees', async () => {
        const c = await count([{ value: '20', pieces: 4 }, { value: '10', pieces: 1 }, { value: '2', pieces: 1 }]);
        expect(c).toMatchObject({ counted: '92.00', variance: '-8.00', hasVariance: true, can: { review: false } });
        const accept = { expectedVersion: 1, decision: 'ACCEPT' as const, varianceCode: 'WRONG_CHANGE', varianceAccountId: acct['699'] };
        expect(await reasonOf(reviewErpCashCount(await clerk(), c.id, accept))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');
        expect(await reasonOf(reviewErpCashCount(await owner(), c.id, { expectedVersion: 1, decision: 'ACCEPT' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(reviewErpCashCount(await owner(), c.id, { ...accept, varianceAccountId: acct[CODES.payable] }))).toBe('ERP_CASH_COUNTER_ACCOUNT');
        expect(await reasonOf(reviewErpCashCount(await owner(), c.id, { ...accept, expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
        const [x, y] = await Promise.all([reviewErpCashCount(await owner(), c.id, accept), reviewErpCashCount(await owner(), c.id, accept)]);
        expect([x.count, y.count]).toEqual([x.count, x.count]);
        expect(x.count).toMatchObject({ status: 'ACCEPTED', varianceCode: 'WRONG_CHANGE', varianceAccountCode: '699', journalId: expect.any(String), reviewedByUserId: w.user.owner });
        expect([await held(), await closing('699')]).toEqual(['92.00', '8.00/0.00']);
        expect(await count([{ value: '2', pieces: 46 }])).toMatchObject({ variance: '0.00' });
    });

    test('money too many posts the other way', async () => {
        const c = await count([{ value: '100', pieces: 1 }, { value: '0.50', pieces: 1 }]);
        await reviewErpCashCount(await owner(), c.id, { expectedVersion: 1, decision: 'ACCEPT', varianceCode: 'UNEXPLAINED', varianceAccountId: acct['699'] });
        expect([await held(), await closing('699')]).toEqual(['100.50', '0.00/0.50']);
    });

    test('a count the books have moved past is counted again, never accepted', async () => {
        const c = await count([{ value: '100', pieces: 1 }]);
        await moved('PAYMENT', '10.00');
        expect(await reasonOf(reviewErpCashCount(await owner(), c.id, { expectedVersion: 1, decision: 'ACCEPT' }))).toBe('ERP_CASH_COUNT_MOVED');
        expect(await reviewErpCashCount(await owner(), c.id, { expectedVersion: 1, decision: 'RECOUNT' })).toMatchObject({ count: { status: 'RECOUNT', journalId: null } });
        expect(await count([{ value: '10', pieces: 9 }])).toMatchObject({ expected: '90.00', variance: '0.00' });
        expect((await listErpCashCounts(await clerk(), b.bookId, { status: 'RECOUNT' })).items.map((i) => i.id)).toEqual([c.id]);
    });

    test('one count waits at a time, a command answers once, and the custodian stays until it is reviewed', async () => {
        const ctx = await clerk();
        const one = { commandId: cmd(), cashBoxId: box.id, countDay: '2026-02-10', denominations: [{ value: '100', pieces: 1 }] };
        const out = await Promise.all([one, { ...one, commandId: cmd() }].map((i) => reasonOf(recordErpCashCount(ctx, b.bookId, i))));
        expect(out.sort()).toEqual(['ERP_CASH_COUNT_WAITING', 'resolved']);
        const [made] = (await listErpCashCounts(ctx, b.bookId)).items;
        const row = await prisma.erpCashCount.findUniqueOrThrow({ where: { id: made.id } });
        expect(await recordErpCashCount(ctx, b.bookId, { ...one, commandId: row.commandId })).toMatchObject({ replayed: true, count: { id: made.id } });
        expect(await reasonOf(recordErpCashCount(ctx, b.bookId, { ...one, commandId: row.commandId, countDay: '2026-02-11' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(changeErpCashBoxCustodian(await clerk(), box.id, { expectedVersion: 1, custodianUserId: w.user.owner }))).toBe('ERP_CASH_BOX_BUSY');
        expect(await reasonOf(count([{ value: '25', pieces: 1 }]))).toBe('ERP_CASH_DENOMINATIONS_NOT_A_EURO_VALUE');
    });
});

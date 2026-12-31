/**
 * P20.3 — TYING THE BANK TO THE BOOKS (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: a statement's closing balance agrees with its ledger
 * account, or every difference is named: what is unmatched, what posted on a
 * later day, what only the books hold, where the two began apart, what no
 * statement shows, and lines nobody has decided. The report reads each side as
 * it stood on the statement's day, so a match undone later is still in the
 * books that day. A dollar account shows its exchange difference and posts
 * none. The overview shows unmatched and overdue money to those who may see it.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankFile, bankTables, cmd, CODES, importLines, postedInvoice, type BankBook } from '../helpers/erp-bank-fixture';
import { proposeErpBankMatch, type ErpBankMatchInput } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { decideErpBankLine, importErpBankStatement, listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';
import { connectErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { getErpBankOverview, getErpBankReconciliation } from '@/app-layer/usecases/erp/bank-reconciliation';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbr');
let b: BankBook;
let invoice: Awaited<ReturnType<typeof postedInvoice>>;
const mv: Record<string, string> = {};
let january = '';

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    invoice = await postedInvoice(prisma, await clerk(), b, 40000, '2026-01-15', '2026-02-05');
    january = (await importLines(await clerk(), b, { from: '2026-01-01', to: '2026-01-31', opening: '1000.00', closing: '1297.50', lines: [{ day: '2026-01-20', amount: '300,00', id: 'R1' }, { day: '2026-01-31', amount: '-2,50', id: 'F1' }] })).statement.id;
    await learn();
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
async function learn() {
    for (const m of await prisma.erpBankMovement.findMany({ where: { tenantId: w.T1 } })) mv[m.externalTransactionId ?? m.id] = m.id;
}
async function match(input: Omit<ErpBankMatchInput, 'commandId'>): Promise<string> {
    const { match: m } = await proposeErpBankMatch(await clerk(), b.bookId, { commandId: cmd(), ...input });
    await approveErpBankMatch(await owner(), m.id, { expectedVersion: 1 });
    return m.id;
}
const tie = async (query = {}, account = b.bankAccountId) => getErpBankReconciliation(await clerk(), account, query);

test('unmatched money is named, and matching it reconciles', async () => {
    expect(await tie()).toMatchObject({
        state: 'RECONCILED_WITH_ITEMS', asOfDay: '2026-01-31', statement: { closing: '1297.50' }, ledgerBalance: '1000.00', difference: '297.50',
        explained: { startingDifference: '0.00', unmatched: '297.50', onlyInBooks: '0.00' }, unexplained: '0.00', outstandingCount: 2, outstandingTruncated: false,
        outstanding: [{ externalId: 'R1', outstanding: '300.00', postedLater: false }, { externalId: 'F1', outstanding: '-2.50' }], exchange: null,
    });
    await match({ movements: [{ movementId: mv.R1 }], targets: [{ kind: 'OPEN_ITEM', openItemId: invoice.item.id, amount: '300.00' }] });
    // The bank's fee arrived a day apart from the receipt, and is accounted on its own.
    expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', difference: '-2.50', outstanding: [{ externalId: 'F1' }] });
    await match({ movements: [{ movementId: mv.F1 }], targets: [{ kind: 'FEE', accountCode: CODES.fee, amount: '-2.50' }] });
    expect(await tie()).toMatchObject({ state: 'RECONCILED', difference: '0.00', ledgerBalance: '1297.50', outstanding: [], onlyInBooks: [], linesInReview: 0, gaps: [] });
});

test('each side is read as it stood on the statement\'s day', async () => {
    await importLines(await clerk(), b, { from: '2026-02-01', to: '2026-02-28', opening: '1297.50', closing: '1397.50', lines: [{ day: '2026-02-26', amount: '100,00', id: 'R2' }] });
    await learn();
    // Matched for a day in March: outstanding on the last of February, and said to be posted later.
    const id = await match({ movements: [{ movementId: mv.R2 }], targets: [{ kind: 'OPEN_ITEM', openItemId: invoice.item.id, amount: '100.00' }], entryDay: '2026-03-02' });
    expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', outstanding: [{ externalId: 'R2', outstanding: '100.00', postedLater: true }] });
    expect(await tie({ statementId: january })).toMatchObject({ state: 'RECONCILED', asOfDay: '2026-01-31' });
    await importLines(await clerk(), b, { from: '2026-03-01', to: '2026-03-10', opening: '1397.50', closing: '1397.50', lines: [] });
    expect(await tie()).toMatchObject({ state: 'RECONCILED', asOfDay: '2026-03-10', ledgerBalance: '1397.50' });
    // Undone on the 12th: still in the books on the 10th, out of them on the 15th.
    await requestErpBankUnmatch(await clerk(), id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-03-12' });
    await decideErpBankUnmatch(await owner(), id, { expectedVersion: 3, decision: 'APPROVE' });
    expect(await tie()).toMatchObject({ state: 'RECONCILED' });
    await importLines(await clerk(), b, { from: '2026-03-11', to: '2026-03-15', opening: '1397.50', closing: '1397.50', lines: [] });
    expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', ledgerBalance: '1297.50', outstanding: [{ externalId: 'R2', postedLater: false }] });
    await match({ movements: [{ movementId: mv.R2 }], targets: [{ kind: 'OPEN_ITEM', openItemId: invoice.item.id, amount: '100.00' }], entryDay: '2026-03-13' });
    expect(await tie()).toMatchObject({ state: 'RECONCILED' });
});

test('an entry only the books hold is listed, and a look-alike line is not reconciled', async () => {
    const day = '2026-03-14';
    await postErpSourceEvent(await clerk(), b.bookId, {
        eventId: cmd(), sourceSystem: 'TEST_TREASURY', documentType: 'ENTRY', sourceId: cmd(), revision: 1, effectType: 'ENTRY', subledger: 'BANK', entryDate: day,
        lines: [{ accountCode: CODES.bank, side: 'DEBIT', amount: '7.00', documentRef: 'CHQ-1' }, { accountCode: CODES.transit, side: 'CREDIT', amount: '7.00' }],
    });
    expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', difference: '-7.00', explained: { onlyInBooks: '7.00', unmatched: '0.00' }, unexplained: '0.00', onlyInBooks: [{ amount: '7.00', entryDay: day, documentRef: 'CHQ-1' }] });
    // The same receipt again through a longer statement, without the bank's id.
    await importLines(await clerk(), b, { from: '2026-02-20', to: '2026-03-16', opening: '1297.50', closing: '1397.50', lines: [{ day: '2026-02-26', amount: '100,00' }] });
    expect(await tie()).toMatchObject({ state: 'NOT_RECONCILED', linesInReview: 1, unexplained: '0.00' });
    const [line] = (await listErpBankReviewLines(await clerk(), b.bankAccountId)).items;
    await decideErpBankLine(await clerk(), line.id, { decision: 'SAME' });
    expect(await tie()).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', linesInReview: 0 });
});

test('money no statement shows is unexplained, and named as a gap', async () => {
    await importLines(await clerk(), b, { from: '2026-03-20', to: '2026-03-25', opening: '1400.00', closing: '1400.00', lines: [] });
    expect(await tie()).toMatchObject({ state: 'NOT_RECONCILED', unexplained: '2.50', gaps: [{ fromDay: '2026-03-16', toDay: '2026-03-20', difference: '2.50' }] });
});

test('a dollar account shows what the rate did, and posts none of it', async () => {
    expect(await tie({}, b.usdAccountId)).toMatchObject({ state: 'NO_STATEMENT', statement: null });
    await importErpBankStatement(await clerk(), b.usdAccountId, { commandId: cmd(), profileId: b.profileId, periodFrom: '2026-02-01', periodTo: '2026-02-28', opening: '0.00', closing: '500.00', bytes: bankFile([{ day: '2026-02-10', amount: '500,00', id: 'U1' }]) });
    await learn();
    await match({ movements: [{ movementId: mv.U1, rate: '0.92' }], targets: [{ kind: 'OTHER', accountCode: CODES.capital, amount: '460.00' }] });
    const journals = await prisma.erpJournal.count({ where: { tenantId: w.T1 } });
    expect(await tie({ closingRate: '0.95' }, b.usdAccountId)).toMatchObject({
        state: 'RECONCILED', ledgerBalance: '500.00', exchange: { bookCurrency: 'EUR', bookValue: '460.00', valueAtRate: '475.00', difference: '15.00' },
    });
    expect(await tie({}, b.usdAccountId)).toMatchObject({ exchange: { closingRate: null, difference: null } });
    expect(await reasonOf(tie({ closingRate: 'x' }, b.usdAccountId))).toBe('ERP_FIELD_INVALID');
    expect(await prisma.erpJournal.count({ where: { tenantId: w.T1 } })).toBe(journals);
});

test('live bank feeds ship off: no approver can connect one (owner decision, 2026-12-22)', async () => {
    const consent = { provider: 'SYNTHETIC', consentReference: 'C-1', consentExpiresOn: '2027-01-31' };
    expect(await reasonOf(connectErpBankFeed(await owner(), b.bankAccountId, consent))).toBe('ERP_BANK_FEEDS_PAUSED');
    expect(await prisma.erpBankFeedConnection.count({ where: { tenantId: w.T1 } })).toBe(0);
});

test('the overview: unmatched, waiting and overdue, for those who hold the bank key', async () => {
    const o = await getErpBankOverview(await clerk(), b.bookId, { asOfDay: '2026-03-31' });
    expect(o.accounts.map((a) => [a.account.label, a.state, a.gapCount])).toEqual([['Dollar account', 'RECONCILED', 0], ['Main account', 'NOT_RECONCILED', 1]]);
    // €480 invoiced, €400 received: €80 is overdue from one customer.
    expect(o.overdue).toEqual({ customers: [{ currency: 'EUR', amount: '80.00', counterparties: 1 }], suppliers: [] });
    expect(o).toMatchObject({ matchesToDecide: 0, unmatchesToDecide: 0, feedsActive: false, matchingActive: true });
    expect(await reasonOf(getErpBankOverview(await w.ctxOf(w.T1, 'reader'), b.bookId))).toBe('ERP_BANK_VIEW_REQUIRED');
    expect(await reasonOf(getErpBankReconciliation(await w.ctxOf(w.T2, 'owner2'), b.bankAccountId))).toBe('status-404');
    expect(await reasonOf(tie({ statementId: 'nope' }))).toBe('status-404');
});

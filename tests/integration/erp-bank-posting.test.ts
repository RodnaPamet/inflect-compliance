/**
 * P20.3 — APPROVING A BANK MATCH, AND UNDOING ONE (Inflect Business), against
 * the real database with row-level security live.
 *
 * The release gate: a €300 confirmed receipt against €480 leaves €180 due;
 * replaying it changes nothing; cash moves from €1,000 to €1,300; a reversal
 * restores the original balance and reopens the allocation.
 *
 * And: nobody approves what they proposed, or their own unmatch; two people
 * approving at once post once; two matches for one transaction or one invoice
 * cannot both be posted; the match, its allocations and its journal commit
 * together; a returned payment opens the invoice again; a journal or an
 * allocation a match made is undone only with the match; the posting brake
 * and a closed period post nothing.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankFile, bankTables, cmd, CODES, IBAN_BUYER, importLines, postedInvoice, type BankBook, type FileLine } from '../helpers/erp-bank-fixture';
import { getErpBankMatch, proposeErpBankMatch, type ErpBankMatchInput } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { importErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import { allocateErpOpenItems, getErpAging, listErpOpenItems, reverseErpAllocation } from '@/app-layer/usecases/erp/open-items';
import { getErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';

let mockPostingActive = true;
jest.mock('@/lib/erp/posting-brake', () => ({ get ERP_POSTING_ACTIVE() { return mockPostingActive; } }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbp');
let b: BankBook;

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});
afterEach(() => { mockPostingActive = true; });

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');

/** The bank's own running balance, so every synthetic statement adds up. */
let bank = 100000;
const text = (minor: number) => (minor / 100).toFixed(2);
/** One transaction on the main account; its id. */
async function moved(line: Omit<FileLine, 'day'> & { day?: string }): Promise<string> {
    const day = line.day ?? '2026-02-10';
    const minor = Math.round(Number(line.amount.replace(',', '.')) * 100);
    const s = await importLines(await clerk(), b, { from: day, to: day, opening: text(bank), closing: text(bank + minor), lines: [{ ...line, day, id: line.id ?? cmd() }] });
    bank += minor;
    return (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
}
const propose = async (input: Omit<ErpBankMatchInput, 'commandId'>, who: 'clerk' | 'owner' | 'controller' = 'clerk') =>
    (await proposeErpBankMatch(await w.ctxOf(w.T1, who), b.bookId, { commandId: cmd(), ...input })).match;
const pay = (movementId: string, openItemId: string, amount: string) => ({ movements: [{ movementId }], targets: [{ kind: 'OPEN_ITEM' as const, openItemId, amount }] });
const owed = async (itemId: string) => (await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-03-31', includeSettled: true })).items.find((i) => i.id === itemId)?.owed;
const customerOwes = async () => (await getErpAging(await clerk(), b.bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-03-31' })).rows.find((r) => r.counterpartyId === b.customerId)?.total ?? '0.00';
async function cash(code: string = CODES.bank): Promise<string> {
    const [eur] = (await getErpTrialBalance(await clerk(), b.bookId)).currencies;
    const row = eur.rows.find((r) => r.code === code);
    return row ? text(Math.round(Number(row.closingDebit) * 100) - Math.round(Number(row.closingCredit) * 100)) : '0.00';
}
/** Whatever happened, the books still balance and the subledger agrees with them. */
async function assertBooksAgree() {
    const trial = await getErpTrialBalance(await clerk(), b.bookId);
    expect(trial.currencies.every((c) => c.balanced)).toBe(true);
    const sub = await getErpSubledgerReconciliation(await clerk(), b.bookId);
    expect(sub.agrees).toBe(true);
}

test('the release gate: €300 against €480, once, and back', async () => {
    const { item, doc } = await postedInvoice(prisma, await clerk(), b);
    expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);
    const receipt = await moved({ amount: '300,00', id: 'R-1', reference: doc.documentNumber as string, payer: 'Buyer', account: IBAN_BUYER });
    const match = await propose(pay(receipt, item.id, '300.00'));
    expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);

    const done = await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 });
    expect(done).toMatchObject({ replayed: false, match: { status: 'APPROVED', decidedByUserId: w.user.owner, targets: [{ openNow: '180.00' }] } });
    expect([await owed(item.id), await cash()]).toEqual(['180.00', '1300.00']);
    const journal = await getErpJournal(await clerk(), done.match.journalId as string);
    expect(journal.lines.map((l) => [l.accountCode, l.debit, l.credit, l.documentRef])).toEqual([[CODES.bank, '300.00', '0.00', null], [CODES.receivable, '0.00', '300.00', doc.documentNumber]]);
    // The ledger is read by more people than the bank is: it names no payer and no bank reference.
    expect([journal.memo, ...journal.lines.map((l) => l.memo)]).toEqual(['Bank match', null, null]);

    const count = () => Promise.all([prisma.erpJournal.count({ where: { tenantId: w.T1 } }), prisma.erpAllocation.count({ where: { tenantId: w.T1 } })]);
    const before = await count();
    expect(await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 })).toMatchObject({ replayed: true, match: { version: 2 } });
    expect(await reasonOf(approveErpBankMatch(await w.ctxOf(w.T1, 'controller'), match.id, { expectedVersion: 1 }))).toBe('ERP_BANK_MATCH_DECIDED');
    expect(await count()).toEqual(before);
    expect([await owed(item.id), await cash()]).toEqual(['180.00', '1300.00']);
    await assertBooksAgree();

    // Neither the journal nor the allocation is undone on its own.
    const allocation = await prisma.erpAllocation.findFirstOrThrow({ where: { debitItemId: item.id, reversedAt: null } });
    expect(allocation).toMatchObject({ allocationSource: 'BANK', amountMinor: 30000 });
    expect(await reasonOf(reverseErpAllocation(await clerk(), allocation.id, { expectedVersion: 1, reversalCode: 'WRONG_ITEM' }))).toBe('ERP_ALLOCATION_BANK');
    await expect(prisma.erpAllocation.update({ where: { id: allocation.id }, data: { reversedAt: new Date(), reversalCode: 'WRONG_ITEM', version: 2 } })).rejects.toThrow(/ERP_ALLOCATION_BANK/);
    expect(await reasonOf(reverseErpJournal(await clerk(), done.match.journalId as string, { commandId: cmd(), entryDate: '2026-02-12' }))).toBe('ERP_BANK_JOURNAL_UNMATCH');

    // Undone: asked by one person, approved by another, by a linked entry.
    expect(await reasonOf(requestErpBankUnmatch(await clerk(), match.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-09' }))).toBe('ERP_BANK_ENTRY_DAY');
    const asked = await requestErpBankUnmatch(await clerk(), match.id, { expectedVersion: 2, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-02-12' });
    expect(asked.match).toMatchObject({ status: 'UNMATCH_REQUESTED', can: { decideUnmatch: false } });
    expect(await cash()).toBe('1300.00');
    expect(await reasonOf(decideErpBankUnmatch(await clerk(), match.id, { expectedVersion: 3, decision: 'APPROVE' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    const undone = await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'APPROVE' });
    expect(undone.match).toMatchObject({ status: 'UNMATCHED', movements: [{ unmatchedAfter: '0.00' }] });
    expect([await owed(item.id), await cash()]).toEqual(['480.00', '1000.00']);
    const reversal = await getErpJournal(await clerk(), undone.match.reversalJournalId as string);
    expect(reversal).toMatchObject({ kind: 'REVERSAL', status: 'POSTED', reversesJournalId: done.match.journalId, draftedByUserId: w.user.clerk, approvedByUserId: w.user.owner });
    expect(await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'APPROVE' })).toMatchObject({ replayed: true });
    expect(await customerOwes()).toBe('480.00');
    // What was undone shows nobody as owing it: only the invoice is open.
    expect((await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-03-31' })).items.map((i) => i.id)).toEqual([item.id]);
    await assertBooksAgree();

    // And the transaction can be matched again, rightly.
    const again = await propose(pay(receipt, item.id, '300.00'));
    await approveErpBankMatch(await owner(), again.id, { expectedVersion: 1 });
    expect([await owed(item.id), await cash()]).toEqual(['180.00', '1300.00']);
});

test('nobody approves what they asked for, and the refusal is recorded', async () => {
    const { item } = await postedInvoice(prisma, await clerk(), b);
    const m = await moved({ amount: '100,00' });
    const match = await propose(pay(m, item.id, '100.00'), 'owner');
    expect(await reasonOf(approveErpBankMatch(await clerk(), match.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    expect(await reasonOf(approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 }))).toBe('ERP_BANK_SELF_APPROVAL');
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: match.id } })).toBe(2);
    expect((await getErpBankMatch(await owner(), match.id)).can.decide).toBe(false);
    const controller = await w.ctxOf(w.T1, 'controller');
    expect(await reasonOf(approveErpBankMatch({ ...controller, apiKeyId: 'k' }, match.id, { expectedVersion: 1 }))).toBe('ERP_PERSON_REQUIRED');
    expect(await reasonOf(approveErpBankMatch(controller, match.id, { expectedVersion: 4 }))).toBe('ERP_STALE_VERSION');
    const approved = await approveErpBankMatch(controller, match.id, { expectedVersion: 1 });
    // The same rule for undoing it, and a request may be declined.
    await requestErpBankUnmatch(controller, match.id, { expectedVersion: 2, unmatchCode: 'DUPLICATE', unmatchDay: '2026-02-11' });
    expect(await reasonOf(decideErpBankUnmatch(controller, match.id, { expectedVersion: 3, decision: 'APPROVE' }))).toBe('ERP_BANK_SELF_APPROVAL');
    const declined = await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'DECLINE' });
    expect(declined.match).toMatchObject({ status: 'APPROVED', unmatch: null, journalId: approved.match.journalId, version: 4 });
});

test('approved by two people at once, it posts once', async () => {
    const { item } = await postedInvoice(prisma, await clerk(), b);
    const m = await moved({ amount: '50,00' });
    const match = await propose(pay(m, item.id, '50.00'));
    const [o, c] = [await owner(), await w.ctxOf(w.T1, 'controller')];
    const all = await Promise.allSettled([o, c, o, c, o].map((ctx) => approveErpBankMatch(ctx, match.id, { expectedVersion: 1 })));
    expect(all.filter((r) => r.status === 'fulfilled' && !r.value.replayed)).toHaveLength(1);
    expect(await prisma.erpSourceEvent.count({ where: { sourceSystem: 'ERP_BANK', sourceId: match.id } })).toBe(1);
    expect(await owed(item.id)).toBe('430.00');
});

test('one transaction, or one invoice, is never spent twice by two matches', async () => {
    const [one, two] = [await postedInvoice(prisma, await clerk(), b), await postedInvoice(prisma, await clerk(), b)];
    const m = await moved({ amount: '480,00' });
    const [first, second] = [await propose(pay(m, one.item.id, '480.00')), await propose(pay(m, two.item.id, '480.00'))];
    const raced = await Promise.allSettled([approveErpBankMatch(await owner(), first.id, { expectedVersion: 1 }), approveErpBankMatch(await w.ctxOf(w.T1, 'controller'), second.id, { expectedVersion: 1 })]);
    expect(raced.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(raced.find((r) => r.status === 'rejected')).toMatchObject({ reason: { details: { reason: 'ERP_BANK_MOVEMENT_EXCEEDED' } } });
    const openOne = [await owed(one.item.id), await owed(two.item.id)].sort();
    expect(openOne).toEqual(['0.00', '480.00']);
    // The other way: two transactions for the invoice still open.
    const left = (await owed(one.item.id)) === '480.00' ? one : two;
    const [x, y] = [await moved({ amount: '300,00' }), await moved({ amount: '300,00' })];
    const [px, py] = [await propose(pay(x, left.item.id, '300.00')), await propose(pay(y, left.item.id, '300.00'))];
    const journals = await prisma.erpJournal.count({ where: { tenantId: w.T1 } });
    await approveErpBankMatch(await owner(), px.id, { expectedVersion: 1 });
    expect(await reasonOf(approveErpBankMatch(await owner(), py.id, { expectedVersion: 1 }))).toBe('ERP_ALLOCATION_EXCEEDS');
    // Refused whole: no journal, no allocation, still waiting.
    expect(await prisma.erpJournal.count({ where: { tenantId: w.T1 } })).toBe(journals + 1);
    expect(await getErpBankMatch(await owner(), py.id)).toMatchObject({ status: 'PROPOSED', journalId: null });
    expect(await owed(left.item.id)).toBe('180.00');
    await assertBooksAgree();
});

test('one receipt for several invoices, a fee, and what is overpaid stays on account', async () => {
    const [one, two] = [await postedInvoice(prisma, await clerk(), b, 10000), await postedInvoice(prisma, await clerk(), b, 5000)];
    const m = await moved({ amount: '197,50' });
    const before = [await cash(CODES.fee), await customerOwes()];
    const match = await propose({
        movements: [{ movementId: m }],
        targets: [
            { kind: 'OPEN_ITEM', openItemId: one.item.id, amount: '120.00' }, { kind: 'OPEN_ITEM', openItemId: two.item.id, amount: '60.00' },
            { kind: 'ON_ACCOUNT', customerId: b.customerId, accountCode: CODES.receivable, amount: '20.00' }, { kind: 'FEE', accountCode: CODES.fee, amount: '-2.50' },
        ],
    });
    await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 });
    expect([await owed(one.item.id), await owed(two.item.id)]).toEqual(['0.00', '0.00']);
    expect(await cash(CODES.fee)).toBe(text(Number(before[0]) * 100 + 250));
    expect(await customerOwes()).toBe(text(Math.round(Number(before[1]) * 100) - 20000));
    // The €20 on account later pays another invoice; undoing the receipt takes that back too.
    const later = await postedInvoice(prisma, await clerk(), b, 5000, '2026-02-12');
    const credit = (await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-03-31' })).items.find((i) => i.owed === '-20.00');
    await allocateErpOpenItems(await clerk(), b.bookId, { debitItemId: later.item.id, creditItemId: credit?.id as string, amount: '20.00', allocationDay: '2026-02-12', commandId: cmd() });
    expect(await owed(later.item.id)).toBe('40.00');
    await requestErpBankUnmatch(await clerk(), match.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-02-13' });
    await decideErpBankUnmatch(await owner(), match.id, { expectedVersion: 3, decision: 'APPROVE' });
    expect([await owed(one.item.id), await owed(two.item.id), await owed(later.item.id)]).toEqual(['120.00', '60.00', '60.00']);
    await assertBooksAgree();
});

test('a payment the bank sent back opens the invoice again, and a mistaken return is undone', async () => {
    const { item } = await postedInvoice(prisma, await clerk(), b);
    const start = [await cash(), await customerOwes()];
    const receipt = await moved({ amount: '480,00' });
    const paid = await approveErpBankMatch(await owner(), (await propose(pay(receipt, item.id, '480.00'))).id, { expectedVersion: 1 });
    expect(await owed(item.id)).toBe('0.00');
    const back = await moved({ amount: '-480,00', day: '2026-02-14' });
    const wrong = await moved({ amount: '-1,00', day: '2026-02-14' });
    const returns = (movementId: string, returnsMatchId = paid.match.id) => propose({ movements: [{ movementId }], targets: [{ kind: 'RETURN', returnsMatchId }] });
    expect(await reasonOf(returns(wrong))).toBe('ERP_BANK_RETURN_NOT_WHOLE');
    expect(await reasonOf(returns(back, 'nope'))).toBe('status-404');
    const ret = await returns(back);
    expect(ret).toMatchObject({ reasons: ['REVERSES_PAYMENT', 'AMOUNT_EXACT'], cash: '-480.00' });
    const done = await approveErpBankMatch(await owner(), ret.id, { expectedVersion: 1 });
    expect(await getErpBankMatch(await owner(), paid.match.id)).toMatchObject({ status: 'RETURNED', returnedByMatchId: ret.id });
    expect([await owed(item.id), await cash(), await customerOwes()]).toEqual(['480.00', ...start]);
    expect(await reasonOf(requestErpBankUnmatch(await clerk(), paid.match.id, { expectedVersion: 3, unmatchCode: 'OTHER', unmatchDay: '2026-02-15' }))).toBe('ERP_BANK_UNMATCH_STATE');
    expect(await reasonOf(returns(back))).toBe('ERP_BANK_MOVEMENT_EXCEEDED');
    await assertBooksAgree();

    await requestErpBankUnmatch(await clerk(), done.match.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-02-15' });
    await decideErpBankUnmatch(await owner(), done.match.id, { expectedVersion: 3, decision: 'APPROVE' });
    // The first payment stands again, its money on the customer's account.
    expect(await getErpBankMatch(await owner(), paid.match.id)).toMatchObject({ status: 'APPROVED', returnedByMatchId: null });
    expect([await owed(item.id), await customerOwes()]).toEqual(['480.00', text(Math.round(Number(start[1]) * 100) - 48000)]);
    await assertBooksAgree();
});

test('a dollar receipt posts its euro value and the exchange difference', async () => {
    const { item } = await postedInvoice(prisma, await clerk(), b);
    const s = await importErpBankStatement(await clerk(), b.usdAccountId, {
        commandId: cmd(), profileId: b.profileId, periodFrom: '2026-02-15', periodTo: '2026-02-15', opening: '0.00', closing: '500.00', bytes: bankFile([{ day: '2026-02-15', amount: '500,00', id: 'USD-1' }]),
    });
    const { movementId } = await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } });
    // $500.00 at 0.95 is €475.00: the invoice is settled and €5.00 lost on the rate.
    const match = await propose({
        movements: [{ movementId: movementId as string, rate: '0.95' }],
        targets: [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '480.00' }, { kind: 'FX_DIFFERENCE', accountCode: CODES.fxLoss, amount: '-5.00' }],
    });
    const done = await approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 });
    const journal = await getErpJournal(await clerk(), done.match.journalId as string);
    expect(journal.lines.map((l) => [l.accountCode, l.debit, l.credit, l.amount, l.currency, l.rate])).toEqual([
        [CODES.bankUsd, '475.00', '0.00', '500.00', 'USD', '0.95'], [CODES.receivable, '0.00', '480.00', '480.00', 'EUR', '1'], [CODES.fxLoss, '5.00', '0.00', '5.00', 'EUR', '1'],
    ]);
    expect(await owed(item.id)).toBe('0.00');
    expect(await cash(CODES.fxLoss)).toBe('5.00');
});

test('paused, or in a closed period, nothing posts and nothing is half done', async () => {
    const { item } = await postedInvoice(prisma, await clerk(), b);
    const m = await moved({ amount: '10,00' });
    const match = await propose(pay(m, item.id, '10.00'));
    mockPostingActive = false;
    expect(await reasonOf(approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 }))).toBe('ERP_POSTING_PAUSED');
    mockPostingActive = true;
    const undo = await propose(pay(await moved({ amount: '20,00' }), item.id, '20.00'));
    await approveErpBankMatch(await owner(), undo.id, { expectedVersion: 1 });
    await requestErpBankUnmatch(await clerk(), undo.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-02-20' });
    for (const code of ['2026-01', '2026-02']) {
        const p = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: b.bookId, periodCode: code } });
        await closeErpFiscalPeriod(await owner(), p.id, { expectedVersion: p.version });
    }
    expect(await reasonOf(approveErpBankMatch(await owner(), match.id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_CLOSED');
    expect(await reasonOf(decideErpBankUnmatch(await owner(), undo.id, { expectedVersion: 3, decision: 'APPROVE' }))).toBe('ERP_PERIOD_CLOSED');
    expect(await getErpBankMatch(await owner(), undo.id)).toMatchObject({ status: 'UNMATCH_REQUESTED', reversalJournalId: null });
    expect(await owed(item.id)).toBe('460.00');
    // Proposed again for a day in the open month, it posts there.
    const later = await propose({ ...pay(m, item.id, '10.00'), entryDay: '2026-03-01' });
    await approveErpBankMatch(await owner(), later.id, { expectedVersion: 1 });
    expect(await owed(item.id)).toBe('450.00');
    await assertBooksAgree();
});

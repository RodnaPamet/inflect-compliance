/**
 * P20.2 — PROPOSING WHAT A BANK TRANSACTION PAID (Inflect Business), against
 * the real database with row-level security live.
 *
 * What the part carries: suggestions rank with their evidence and what would
 * stay open, and write nothing; two invoices of one amount are tied, never
 * chosen by order; a proposal must add up to the cent and never takes more
 * than a transaction or an open item holds; it shows the balances approving it
 * would leave and posts nothing; the reasons are the server's; the invoice,
 * the payment and the fiscal receipt stay three references; the brake stops
 * suggestions and leaves matching by hand.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, CODES, IBAN_BUYER, importLines, postedInvoice, type BankBook } from '../helpers/erp-bank-fixture';
import {
    getErpBankMatch, listErpBankMatches, listErpBankMovements, proposeErpBankMatch, rejectErpBankMatch, suggestErpBankMatches, type ErpBankMatchInput,
} from '@/app-layer/usecases/erp/bank-matches';
import { importErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import { bankFile } from '../helpers/erp-bank-fixture';

let mockMatchingActive = true;
jest.mock('@/lib/erp/bank-brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/bank-brake') }, 'ERP_BANK_MATCHING_ACTIVE', { enumerable: true, get: () => mockMatchingActive }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbm');
let b: BankBook;
let first: Awaited<ReturnType<typeof postedInvoice>>;
let second: typeof first;
const mv: Record<string, string> = {};

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    const clerk = await w.ctxOf(w.T1, 'clerk');
    first = await postedInvoice(prisma, clerk, b);
    second = await postedInvoice(prisma, clerk, b);
    await importLines(clerk, b, {
        from: '2026-02-01', to: '2026-02-28', opening: '1000.00', closing: '1877.50',
        lines: [
            { day: '2026-02-10', amount: '300,00', id: 'PART', reference: `INV ${first.doc.documentNumber}`, payer: 'BUYER OOD', account: IBAN_BUYER },
            { day: '2026-02-11', amount: '480,00', id: 'FULL', payer: 'Buyer' },
            { day: '2026-02-12', amount: '-2,50', id: 'FEE', details: 'Monthly fee' },
            { day: '2026-02-13', amount: '100,00', id: 'ODD' },
        ],
    });
    await importErpBankStatement(clerk, b.usdAccountId, {
        commandId: cmd(), profileId: b.profileId, periodFrom: '2026-02-01', periodTo: '2026-02-28', opening: '0.00', closing: '550.00', bytes: bankFile([{ day: '2026-02-15', amount: '550,00', id: 'USD', reference: second.doc.documentNumber as string }]),
    });
    for (const m of await prisma.erpBankMovement.findMany({ where: { tenantId: w.T1 } })) mv[m.externalTransactionId as string] = m.id;
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});
afterEach(() => { mockMatchingActive = true; });

const propose = async (over: Partial<ErpBankMatchInput>, who: 'clerk' | 'owner' | 'reader' = 'clerk') =>
    proposeErpBankMatch(await w.ctxOf(w.T1, who), b.bookId, { commandId: cmd(), movements: [{ movementId: mv.PART }], targets: [{ kind: 'OPEN_ITEM', openItemId: first.item.id, amount: '300.00' }], ...over });

test('suggestions say why and what stays open, and write nothing', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const part = await suggestErpBankMatches(clerk, mv.PART);
    expect(part).toMatchObject({ bookCurrency: 'EUR', itemsTruncated: false, movement: { amount: '300.00', remaining: '300.00', payer: 'BUYER OOD' } });
    expect(part.suggestions[0]).toMatchObject({
        certainty: 'STRONG', reasons: ['REFERENCE', 'AMOUNT_PARTIAL', 'COUNTERPARTY_NAME', 'DATE_NEAR'],
        items: [{ openItemId: first.item.id, amount: '300.00', open: '480.00', leavesOpen: '180.00', documentRef: first.doc.documentNumber, counterpartyName: 'Buyer OOD' }],
    });
    // Two invoices of €480: neither is chosen by its order.
    const full = await suggestErpBankMatches(clerk, mv.FULL);
    expect(full.suggestions.slice(0, 2).map((s) => s.certainty)).toEqual(['TIED', 'TIED']);
    expect((await suggestErpBankMatches(clerk, mv.ODD)).suggestions).toEqual([]);
    expect((await suggestErpBankMatches(clerk, mv.USD)).suggestions[0]).toMatchObject({ certainty: 'UNSURE', reasons: expect.arrayContaining(['REFERENCE', 'CURRENCY_DIFFERS']) });
    expect(await prisma.erpBankMatch.count({ where: { tenantId: w.T1 } })).toBe(0);
    expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceSystem: 'ERP_BANK' } })).toBe(0);
    expect(await prisma.erpAllocation.count({ where: { tenantId: w.T1 } })).toBe(0);
});

test('the work list shows what is unmatched and how sure the best suggestion is', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const open = await listErpBankMovements(clerk, b.bookId);
    expect(open.items.map((m) => [m.externalId, m.remaining, m.suggestion?.certainty ?? null])).toEqual([
        ['USD', '550.00', 'UNSURE'], ['ODD', '100.00', null], ['FEE', '-2.50', null], ['FULL', '480.00', 'TIED'], ['PART', '300.00', 'STRONG'],
    ]);
    const one = await listErpBankMovements(clerk, b.bookId, { bankAccountId: b.bankAccountId, limit: 1 });
    expect(one.items.map((m) => m.externalId)).toEqual(['ODD']);
    expect((await listErpBankMovements(clerk, b.bookId, { bankAccountId: b.bankAccountId, limit: 10, cursor: one.nextCursor as string })).items.map((m) => m.externalId)).toEqual(['FEE', 'FULL', 'PART']);
});

test('a proposal shows the balances it would leave, and posts nothing', async () => {
    const journals = await prisma.erpJournal.count({ where: { tenantId: w.T1 } });
    const commandId = cmd();
    const { match, replayed } = await propose({ commandId, fiscalReceiptRef: 'FR-000123', note: 'Paid <b>in part</b>' });
    expect(replayed).toBe(false);
    expect(match).toMatchObject({
        status: 'PROPOSED', source: 'PERSON', entryDay: '2026-02-10', currency: 'EUR', cash: '300.00', note: 'Paid in part', reasons: ['REFERENCE', 'AMOUNT_PARTIAL', 'COUNTERPARTY_NAME', 'DATE_NEAR'],
        movements: [{ taken: '300.00', unmatchedAfter: '0.00', bankAccountLabel: 'Main account' }],
        targets: [{ kind: 'OPEN_ITEM', openNow: '480.00', openAfter: '180.00', counterpartyName: 'Buyer OOD', accountCode: CODES.receivable }],
        bankBalances: [{ before: '1000.00', after: '1300.00' }], journalId: null, can: { decide: false, withdraw: true, requestUnmatch: false },
        // Three references, and none of them says anything was filed.
        references: { documents: [first.doc.documentNumber], payments: ['PART'], fiscalReceipt: 'FR-000123', filingStatus: 'NOT_PROVEN' },
    });
    expect(await propose({ commandId, fiscalReceiptRef: 'FR-000123', note: 'Paid <b>in part</b>' })).toMatchObject({ replayed: true, match: { id: match.id } });
    expect(await reasonOf(propose({ commandId }))).toBe('ERP_BANK_MATCH_COMMAND_REUSED');
    expect(await prisma.erpJournal.count({ where: { tenantId: w.T1 } })).toBe(journals);
    expect(await getErpBankMatch(await w.ctxOf(w.T1, 'owner'), match.id)).toMatchObject({ can: { decide: true, withdraw: false } });
    expect((await listErpBankMovements(await w.ctxOf(w.T1, 'clerk'), b.bookId, { state: 'ALL' })).items.find((m) => m.externalId === 'PART')).toMatchObject({ remaining: '300.00', pendingMatchIds: [match.id] });

    // The proposer may withdraw it; the transaction is unmatched still.
    const clerk = await w.ctxOf(w.T1, 'clerk');
    expect(await reasonOf(rejectErpBankMatch(clerk, match.id, { expectedVersion: 1, rejectionCode: 'BORED' }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(rejectErpBankMatch(clerk, match.id, { expectedVersion: 7, rejectionCode: 'OTHER' }))).toBe('ERP_STALE_VERSION');
    expect(await rejectErpBankMatch(clerk, match.id, { expectedVersion: 1, rejectionCode: 'WRONG_ITEM' })).toMatchObject({ replayed: false, match: { status: 'REJECTED', rejectionCode: 'WRONG_ITEM', can: { decide: false, withdraw: false } } });
    expect(await rejectErpBankMatch(clerk, match.id, { expectedVersion: 1, rejectionCode: 'WRONG_ITEM' })).toMatchObject({ replayed: true });
    expect(await reasonOf(rejectErpBankMatch(clerk, match.id, { expectedVersion: 2, rejectionCode: 'OTHER' }))).toBe('ERP_BANK_MATCH_DECIDED');
    const listed = await listErpBankMatches(clerk, b.bookId, { status: 'REJECTED' });
    expect(listed.items).toMatchObject([{ id: match.id, documents: [first.doc.documentNumber], kinds: ['OPEN_ITEM'], movementCount: 1 }]);
    expect((await listErpBankMatches(clerk, b.bookId, { status: 'PROPOSED' })).items).toEqual([]);
});

test('a match adds up to the cent and takes no more than there is', async () => {
    const item = (openItemId: string, amount: string) => ({ kind: 'OPEN_ITEM' as const, openItemId, amount });
    await expect(propose({ targets: [item(first.item.id, '299.99')] })).rejects.toMatchObject({ details: { reason: 'ERP_BANK_MATCH_UNBALANCED', difference: '0.01' } });
    expect(await reasonOf(propose({ targets: [] }))).toBe('ERP_BANK_MATCH_UNBALANCED');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.PART, amount: '300.01' }] }))).toBe('ERP_BANK_MOVEMENT_EXCEEDED');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.PART, amount: '-300.00' }] }))).toBe('ERP_BANK_MOVEMENT_EXCEEDED');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.PART, amount: '0.001' }] }))).toBe('ERP_AMOUNT_PRECISION');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.FULL }], targets: [item(first.item.id, '480.01')] }))).toBe('ERP_ALLOCATION_EXCEEDS');
    expect(await reasonOf(propose({ targets: [item(first.item.id, '-300.00')] }))).toBe('ERP_ALLOCATION_EXCEEDS');
    expect(await reasonOf(propose({ targets: [item(first.item.id, '100.00'), item(first.item.id, '200.00')] }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.PART }, { movementId: mv.PART }] }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(propose({ movements: [{ movementId: 'nope' }] }))).toBe('status-404');
    expect(await reasonOf(propose({ targets: [item('nope', '300.00')] }))).toBe('status-404');
    expect(await reasonOf(propose({ entryDay: '2026-02-09' }))).toBe('ERP_BANK_ENTRY_DAY');
    expect(await reasonOf(propose({ entryDay: '2026-09-09' }))).toBe('ERP_PERIOD_NOT_OPEN');
    expect(await reasonOf(propose({ movements: [{ movementId: mv.PART, rate: '1.1' }] }))).toBe('ERP_FIELD_INVALID');
});

test('fees, discounts, overpayments and transfers each go to the right account', async () => {
    const both = await propose({
        movements: [{ movementId: mv.FULL }, { movementId: mv.FEE }],
        targets: [{ kind: 'OPEN_ITEM', openItemId: first.item.id, amount: '470.00' }, { kind: 'ON_ACCOUNT', customerId: b.customerId, accountCode: CODES.receivable, amount: '10.00' }, { kind: 'FEE', accountCode: CODES.fee, amount: '-2.50' }],
    });
    expect(both.match).toMatchObject({ cash: '477.50', targets: [{ openAfter: '10.00' }, { kind: 'ON_ACCOUNT', counterpartyName: 'Buyer OOD' }, { kind: 'FEE', amount: '-2.50', accountCode: CODES.fee }], bankBalances: [{ after: '1477.50' }] });
    const to = (t: ErpBankMatchInput['targets'][number]) => reasonOf(propose({ targets: [{ amount: '300.00', ...t }] }));
    expect(await to({ kind: 'FEE', accountCode: CODES.receivable })).toBe('ERP_POSTING_ACCOUNT_ROLE');
    expect(await to({ kind: 'FEE', accountCode: '999' })).toBe('ERP_ACCOUNT_UNKNOWN');
    expect(await to({ kind: 'ON_ACCOUNT', customerId: b.customerId, accountCode: CODES.payable })).toBe('ERP_POSTING_ACCOUNT_ROLE');
    expect(await to({ kind: 'ON_ACCOUNT', customerId: b.customerId, supplierId: b.supplierId, accountCode: CODES.receivable })).toBe('ERP_PARTY_MISMATCH');
    expect(await to({ kind: 'ON_ACCOUNT', customerId: b.supplierId, accountCode: CODES.receivable })).toBe('ERP_PARTY_MISMATCH');
    expect(await to({ kind: 'FX_DIFFERENCE', accountCode: CODES.fxGain })).toBe('ERP_BANK_FX_NOT_FOREIGN');
    expect(await propose({ movements: [{ movementId: mv.ODD }], targets: [{ kind: 'TRANSFER', accountCode: CODES.transit, amount: '100.00' }] })).toMatchObject({ match: { reasons: ['CHOSEN_BY_HAND'], score: 0 } });
});

test('a receipt in another currency names its rate and its exchange difference', async () => {
    const targets = [{ kind: 'OPEN_ITEM' as const, openItemId: second.item.id, amount: '480.00' }, { kind: 'FX_DIFFERENCE' as const, accountCode: CODES.fxGain, amount: '26.00' }];
    expect(await reasonOf(propose({ movements: [{ movementId: mv.USD }], targets }))).toBe('ERP_BANK_RATE_REQUIRED');
    // $550.00 at 0.92 is €506.00 against an invoice of €480.00.
    const { match } = await propose({ movements: [{ movementId: mv.USD, rate: '0.92' }], targets });
    expect(match).toMatchObject({ cash: '506.00', movements: [{ currency: 'USD', taken: '550.00', rate: '0.92', inBookCurrency: '506.00' }], targets: [{ openAfter: '0.00' }, { kind: 'FX_DIFFERENCE', amount: '26.00' }] });
    expect(match.reasons).toEqual(expect.arrayContaining(['REFERENCE', 'CURRENCY_DIFFERS']));
});

test('the brake stops suggestions; a person still matches by hand', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    mockMatchingActive = false;
    expect(await reasonOf(suggestErpBankMatches(clerk, mv.PART))).toBe('ERP_BANK_MATCHING_PAUSED');
    const list = await listErpBankMovements(clerk, b.bookId);
    expect(list.matchingActive).toBe(false);
    expect(list.items.every((m) => m.suggestion === null)).toBe(true);
    const { match } = await propose({ movements: [{ movementId: mv.PART, amount: '1.00' }], targets: [{ kind: 'OPEN_ITEM', openItemId: first.item.id, amount: '1.00' }] });
    expect(match.status).toBe('PROPOSED');
    expect(await reasonOf(proposeErpBankMatch(clerk, b.bookId, { commandId: cmd(), movements: [{ movementId: mv.PART }], targets: [] }, { source: 'AGENT' }))).toBe('ERP_BANK_MATCHING_PAUSED');
});

test('nobody without the bank key proposes or reads; the database holds the rest', async () => {
    expect(await reasonOf(propose({}, 'reader'))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    const reader = await w.ctxOf(w.T1, 'reader');
    expect(await reasonOf(listErpBankMovements(reader, b.bookId))).toBe('ERP_BANK_VIEW_REQUIRED');
    expect(await reasonOf(suggestErpBankMatches(reader, mv.PART))).toBe('ERP_BANK_VIEW_REQUIRED');
    const k = await prisma.erpBankMatch.findFirstOrThrow({ where: { tenantId: w.T1, matchStatus: 'PROPOSED' }, include: { targets: true } });
    const other = await w.ctxOf(w.T2, 'owner2');
    expect(await reasonOf(getErpBankMatch(other, k.id))).toBe('status-404');
    expect(await reasonOf(listErpBankMatches(other, b.bookId))).toBe('status-404');
    // No journal, no approval; what it says is frozen; its sides are written once.
    await expect(prisma.erpBankMatch.update({ where: { id: k.id }, data: { matchStatus: 'APPROVED', decidedAt: new Date(), decidedByUserId: w.user.owner, journalId: 'x', version: 2 } })).rejects.toThrow(/ERP_BANK_MATCH_JOURNAL/);
    await expect(prisma.erpBankMatch.update({ where: { id: k.id }, data: { bookMinor: 1, version: 2 } })).rejects.toThrow(/ERP_BANK_MATCH_FIXED/);
    await expect(prisma.erpBankMatchTarget.update({ where: { id: k.targets[0].id }, data: { signedMinor: 1 } })).rejects.toThrow(/ERP_BANK_MATCH_FIXED/);
    const { id: _id, ...t } = k.targets[0];
    await expect(prisma.erpBankMatchTarget.create({ data: { ...t, position: 99 } })).rejects.toThrow(/ERP_BANK_MATCH_FIXED/);
    const { targets: _t, id: _i, ...head } = k;
    await expect(prisma.erpBankMatch.create({ data: { ...head, commandId: cmd() } })).rejects.toThrow(/ERP_BANK_MATCH_UNBALANCED/);
});

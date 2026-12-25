/**
 * The ways one real transaction is told twice, and two are told as one
 * (Inflect Business P20). Every case was found by reading the finished phase
 * as an adversary: a receipt waiting in review when another record of it
 * arrives, an id the bank sends again, a reference worded another way, a gap
 * nobody accepted, an account closed and opened again, a payment sent back
 * while its match is being undone. The bank's money is counted once, and a
 * decision a person got wrong can be corrected.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerWorld } from '../helpers/erp-ledger-fixture';
import { bankBook, bankTables, cmd, CODES, IBAN_MAIN, importLines, postedInvoice, type BankBook, type FileLine } from '../helpers/erp-bank-fixture';
import { connectErpBankFeed, readErpBankFeed, settleErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { decideErpBankLine, listErpBankReviewLines, listErpBankStatements, markErpBankDuplicate, separateErpBankLine } from '@/app-layer/usecases/erp/bank-statements';
import { getErpBankMatch, listErpBankMovements, proposeErpBankMatch, suggestErpBankMatches, type ErpBankMatchInput } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { getErpBankReconciliation } from '@/app-layer/usecases/erp/bank-reconciliation';
import { createErpBankAccount, updateErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { importErpOpening, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { clearSyntheticBank, scriptSyntheticBank } from '@/lib/erp/bank-feed/synthetic';
import { encryptField } from '@/lib/security/encryption';
import { addDays } from '@/lib/erp/sales';

// Feeds are off in what ships (U12); these cases read the synthetic bank.
jest.mock('@/lib/erp/bank-brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/bank-brake') }, 'ERP_BANK_FEEDS_ACTIVE', { enumerable: true, get: () => true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let w: LedgerWorld;
let b: BankBook;
let n = 0;
let opening: string | undefined = '1000.00';
beforeEach(async () => {
    w = ledgerWorld(prisma, `erpbd${++n}`);
    await w.setUp();
    b = await bankBook(prisma, w, opening ? { opening } : {});
    bank = 100000;
});
afterEach(async () => {
    clearSyntheticBank();
    await w.tearDown(bankTables(prisma));
});
afterAll(async () => { await prisma.$disconnect(); });

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const today = new Date().toISOString().slice(0, 10);
const connect = async (accountId = b.bankAccountId) =>
    connectErpBankFeed(await owner(), accountId, { provider: 'SYNTHETIC', consentReference: 'CONSENT-SECRET-9', consentExpiresOn: addDays(today, 90) });
const page = (fromDay: string, toDay: string, opening: string, closing: string, transactions: unknown[]) =>
    ({ accountIdentifier: IBAN_MAIN, currency: 'EUR', fromDay, toDay, opening, closing, transactions });

/** What the account holds: every transaction that counts, by amount in cents. */
const counted = async (accountId = b.bankAccountId) =>
    (await prisma.erpBankMovement.findMany({ where: { bankAccountId: accountId, duplicateOfMovementId: null }, orderBy: { createdAt: 'asc' } })).map((m) => m.signedMinor);
const movementOf = async (externalTransactionId: string) => (await prisma.erpBankMovement.findFirstOrThrow({ where: { tenantId: w.T1, externalTransactionId }, orderBy: { createdAt: 'asc' } })).id;
const review = async () => (await listErpBankReviewLines(await clerk(), b.bankAccountId)).items;
const tie = async (accountId = b.bankAccountId) => getErpBankReconciliation(await clerk(), accountId);

/** The bank's own running balance, so every synthetic statement adds up. */
let bank = 100000;
const text = (minor: number) => (minor / 100).toFixed(2);
async function moved(day: string, minor: number, id: string): Promise<string> {
    const lines: FileLine[] = [{ day, amount: text(minor).replace('.', ','), id }];
    const s = await importLines(await clerk(), b, { from: day, to: day, opening: text(bank), closing: text(bank + minor), lines });
    bank += minor;
    return (await prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } })).movementId as string;
}
const propose = async (movementId: string, targets: ErpBankMatchInput['targets'], extra: Partial<ErpBankMatchInput> = {}) =>
    (await proposeErpBankMatch(await clerk(), b.bookId, { commandId: cmd(), movements: [{ movementId }], targets, ...extra })).match;
const approve = async (id: string) => approveErpBankMatch(await owner(), id, { expectedVersion: 1 });

/** A €300.00 receipt on 1 February from a file, then a feed that sends one on 3 February under its own id. */
const T9 = { id: 'T-9', bookingDay: '2026-02-03', amount: '300.00' };
async function twoReceiptsOneWaiting(): Promise<string> {
    await importLines(await clerk(), b, { from: '2026-02-01', to: '2026-02-01', opening: '1000.00', closing: '1300.00', lines: [{ day: '2026-02-01', amount: '300,00' }] });
    const feed = await connect();
    scriptSyntheticBank(IBAN_MAIN, { pages: [page('2026-02-02', '2026-02-04', '1300.00', '1600.00', [T9])] });
    expect((await readErpBankFeed(await clerk(), feed.id)).counts).toMatchObject({ review: 1, new: 0 });
    return feed.id;
}

describe('one receipt waiting for a person while another record of it arrives', () => {
    test('decided apart, the file that also tells of it is compared with it, not with the earlier receipt', async () => {
        await twoReceiptsOneWaiting();
        const c = await clerk();
        const [waiting] = await review();
        await decideErpBankLine(c, waiting.id, { decision: 'DISTINCT', seenMovementIds: waiting.candidates.map((x) => x.id) });
        await importLines(c, b, { from: '2026-02-02', to: '2026-02-04', opening: '1300.00', closing: '1600.00', lines: [{ day: '2026-02-03', amount: '300,00' }] });
        const [line] = await review();
        // The file tells its own two receipts apart, so only the feed's is in question.
        expect(line.candidates.map((x) => x.externalId)).toEqual(['T-9']);
        await decideErpBankLine(c, line.id, { decision: 'SAME' });
        expect(await counted()).toEqual([30000, 30000]);
        expect(await review()).toEqual([]);
    });

    test('a file brings it while the feed\'s line waits: calling the line separate means having seen that one too', async () => {
        await twoReceiptsOneWaiting();
        const c = await clerk();
        const [before] = await review();
        expect(before.candidates).toHaveLength(1);
        await importLines(c, b, { from: '2026-02-02', to: '2026-02-04', opening: '1300.00', closing: '1600.00', lines: [{ day: '2026-02-03', amount: '300,00' }] });
        // The page the clerk has open still shows one candidate.
        const refused = await decideErpBankLine(c, before.id, { decision: 'DISTINCT', seenMovementIds: before.candidates.map((x) => x.id) }).then(() => null, (e) => e.details);
        expect(refused).toMatchObject({ reason: 'ERP_BANK_LINE_LOOK_ALIKE', movementIds: [expect.any(String)] });
        const [now] = await review();
        expect(now.candidates.map((x) => x.bookingDay).sort()).toEqual(['2026-02-01', '2026-02-03']);
        await decideErpBankLine(c, now.id, { decision: 'SAME', movementId: refused.movementIds[0] });
        expect(await counted()).toEqual([30000, 30000]);
        expect((await tie()).statement?.closing).toBe('1600.00');
    });

    test('an id the feed sends again after starting over is never counted twice', async () => {
        const feedId = await twoReceiptsOneWaiting();
        const c = await clerk();
        scriptSyntheticBank(IBAN_MAIN, { expired: ['syn.1'], pages: [page('2026-02-02', '2026-02-05', '1300.00', '1600.00', [T9])] });
        expect(await readErpBankFeed(c, feedId)).toMatchObject({ restarted: true });
        for (;;) {
            const [line] = await review();
            if (!line) break;
            const seen = line.candidates.map((x) => x.id);
            const again = line.candidates.find((x) => x.bookingDay === '2026-02-03');
            await decideErpBankLine(c, line.id, again ? { decision: 'SAME', movementId: again.id } : { decision: 'DISTINCT', seenMovementIds: seen });
        }
        expect(await counted()).toEqual([30000, 30000]);
        expect(await prisma.erpBankMovement.count({ where: { tenantId: w.T1, externalTransactionId: 'T-9' } })).toBe(1);
    });

    test('the bank words the reference another way in its file: it waits, and pays one invoice', async () => {
        const c = await clerk();
        const feed = await connect();
        scriptSyntheticBank(IBAN_MAIN, { pages: [page('2026-02-02', '2026-02-04', '1000.00', '1300.00', [{ ...T9, reference: 'INV-1001' }])] });
        await readErpBankFeed(c, feed.id);
        const file = await importLines(c, b, { from: '2026-02-02', to: '2026-02-04', opening: '1000.00', closing: '1300.00', lines: [{ day: '2026-02-03', amount: '300,00', id: 'FT26034', reference: 'Payment INV-1001' }] });
        expect(file.counts).toMatchObject({ new: 0, review: 1 });
        expect(await counted()).toEqual([30000]);
        const [line] = await review();
        await decideErpBankLine(c, line.id, { decision: 'SAME' });
        expect(await counted()).toEqual([30000]);
    });
});

describe('a decision a person got wrong', () => {
    test('taken for the same by mistake: an approver separates it, once', async () => {
        await twoReceiptsOneWaiting();
        const c = await clerk();
        const [line] = await review();
        await decideErpBankLine(c, line.id, { decision: 'SAME' });
        expect(await counted()).toEqual([30000]);
        // Money goes missing from the books, so it is an approver's to correct.
        expect(await reasonOf(separateErpBankLine(c, line.id))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect((await listErpBankReviewLines(await owner(), b.bankAccountId)).takenAsSame.map((x) => x.id)).toEqual([line.id]);
        await separateErpBankLine(await owner(), line.id);
        expect(await counted()).toEqual([30000, 30000]);
        expect(await reasonOf(separateErpBankLine(await owner(), line.id))).toBe('ERP_BANK_LINE_NOT_SAME');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_BANK_LINE_SEPARATED' } })).toBe(1);
    });

    test('counted twice by mistake: marked as a duplicate it counts nowhere, and can be taken back', async () => {
        await twoReceiptsOneWaiting();
        const [c, o] = [await clerk(), await owner()];
        const [line] = await review();
        await decideErpBankLine(c, line.id, { decision: 'DISTINCT', seenMovementIds: line.candidates.map((x) => x.id) });
        const [first, second] = (await prisma.erpBankMovement.findMany({ where: { tenantId: w.T1 }, orderBy: { createdAt: 'asc' } })).map((m) => m.id);
        expect(await reasonOf(markErpBankDuplicate(c, second, { duplicateOfMovementId: first }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        // In the books, or on its way there, its match goes first.
        const { item } = await postedInvoice(prisma, c, b, 25000);
        const match = await propose(second, [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '300.00' }]);
        expect(await reasonOf(markErpBankDuplicate(o, second, { duplicateOfMovementId: first }))).toBe('ERP_BANK_MOVEMENT_MATCHED');
        await approve(match.id);
        expect(await reasonOf(markErpBankDuplicate(o, second, { duplicateOfMovementId: first }))).toBe('ERP_BANK_MOVEMENT_MATCHED');
        await requestErpBankUnmatch(c, match.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-03-02' });
        await decideErpBankUnmatch(o, match.id, { expectedVersion: 3, decision: 'APPROVE' });

        expect(await markErpBankDuplicate(o, second, { duplicateOfMovementId: first })).toMatchObject({ replayed: false });
        expect(await markErpBankDuplicate(o, second, { duplicateOfMovementId: first })).toMatchObject({ replayed: true });
        expect(await counted()).toEqual([30000]);
        expect(await reasonOf(propose(second, [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '300.00' }]))).toBe('ERP_BANK_MOVEMENT_DUPLICATE');
        // The one it repeats is a real one, so the pair can never point round in a circle.
        expect(await reasonOf(markErpBankDuplicate(o, first, { duplicateOfMovementId: second }))).toBe('ERP_BANK_DUPLICATE_REFUSED');
        await markErpBankDuplicate(o, second, { duplicateOfMovementId: null });
        expect(await counted()).toEqual([30000, 30000]);
    });

    test('two lines of one statement are two transactions, whatever anybody says', async () => {
        await importLines(await clerk(), b, { from: '2026-02-01', to: '2026-02-03', opening: '1000.00', closing: '1610.00', lines: [
            { day: '2026-02-02', amount: '300,00', id: 'A-1' }, { day: '2026-02-02', amount: '300,00', id: 'A-2' }, { day: '2026-02-03', amount: '10,00', id: 'A-3' },
        ] });
        expect(await counted()).toHaveLength(3);
        const o = await owner();
        expect(await reasonOf(markErpBankDuplicate(o, await movementOf('A-2'), { duplicateOfMovementId: await movementOf('A-1') }))).toBe('ERP_BANK_DUPLICATE_REFUSED');
        // Another amount is another transaction.
        expect(await reasonOf(markErpBankDuplicate(o, await movementOf('A-3'), { duplicateOfMovementId: await movementOf('A-1') }))).toBe('ERP_BANK_DUPLICATE_REFUSED');
        expect(await reasonOf(markErpBankDuplicate(await w.ctxOf(w.T2, 'owner2'), await movementOf('A-2'), { duplicateOfMovementId: null }))).toBe('status-404');
        expect(await counted()).toHaveLength(3);
    });
});

describe('a gap in the feed', () => {
    test('rolling back and reading the same answer again does not make a gap go away', async () => {
        const c = await clerk();
        const feed = await connect();
        const P1 = page('2026-02-01', '2026-02-05', '1000.00', '1300.00', [{ id: 'T-1', bookingDay: '2026-02-03', amount: '300.00' }]);
        const P2 = page('2026-02-06', '2026-02-10', '1800.00', '1900.00', [{ id: 'T-2', bookingDay: '2026-02-07', amount: '100.00' }]);
        scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2] });
        const read = await readErpBankFeed(c, feed.id);
        expect(read.outcome).toBe('GAP');
        const verified = read.feed.checkpoints.filter((x) => x.verified);
        expect(verified).toHaveLength(1);
        await settleErpBankFeed(c, feed.id, { expectedVersion: read.feed.version, action: 'ROLL_BACK', checkpointId: verified[0].id });
        const again = await readErpBankFeed(c, feed.id);
        expect(again).toMatchObject({ outcome: 'GAP', feed: { can: { read: false, settleGap: true } } });
        expect(again.feed.checkpoints[0]).toMatchObject({ verified: false, gap: '500.00' });
        expect(await counted()).toEqual([30000, 10000]);
    });

    test('a page that starts on the day the last one ended still has to carry its balance on', async () => {
        const c = await clerk();
        const feed = await connect();
        const P1 = page('2026-02-01', '2026-02-10', '1000.00', '1300.00', [{ id: 'T-1', bookingDay: '2026-02-03', amount: '300.00' }]);
        const P2 = page('2026-02-10', '2026-02-12', '9000.00', '9100.00', [{ id: 'T-2', bookingDay: '2026-02-11', amount: '100.00' }]);
        scriptSyntheticBank(IBAN_MAIN, { pages: [P1, P2] });
        expect(await readErpBankFeed(c, feed.id)).toMatchObject({ outcome: 'GAP' });
        const { gaps } = await listErpBankStatements(c, b.bankAccountId);
        expect(gaps).toHaveLength(1);
        expect((await tie()).state).not.toBe('RECONCILED');
    });
});

describe('an account that was closed', () => {
    test('is opened again under its own statements, never connected as a second account', async () => {
        const [c, o] = [await clerk(), await owner()];
        const statement = { from: '2026-02-01', to: '2026-02-05', opening: '1000.00', closing: '1300.00', lines: [{ day: '2026-02-03', amount: '300,00', id: 'T-1' }] };
        await importLines(c, b, statement);
        await updateErpBankAccount(c, b.bankAccountId, { expectedVersion: 1, close: true });
        const again = { label: 'Again', identifierKind: 'IBAN' as const, identifier: IBAN_MAIN, currency: 'EUR', ledgerAccountCode: CODES.bank };
        expect(await reasonOf(createErpBankAccount(c, b.bookId, again))).toBe('ERP_BANK_ACCOUNT_CLOSED_HOLDS_STATEMENTS');
        expect(await reasonOf(importLines(c, b, statement))).toBe('ERP_BANK_ACCOUNT_CLOSED');
        await updateErpBankAccount(c, b.bankAccountId, { expectedVersion: 2, reopen: true });
        // The statement it already holds adds nothing.
        await importLines(c, b, statement);
        expect(await counted()).toEqual([30000]);
        const { item } = await postedInvoice(prisma, c, b, 25000);
        const match = await propose(await movementOf('T-1'), [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '300.00' }]);
        await approveErpBankMatch(o, match.id, { expectedVersion: 1 });
        expect(await tie()).toMatchObject({ state: 'RECONCILED', ledgerBalance: '1300.00', unexplained: '0.00' });
    });
});

describe('what is kept, and how', () => {
    test('no payment text, transaction id, consent or account number is readable in the tables or the audit trail', async () => {
        const c = await clerk();
        await connect();
        await importLines(c, b, { from: '2026-02-01', to: '2026-02-01', opening: '1000.00', closing: '1300.00', lines: [{ day: '2026-02-01', amount: '300,00', reference: 'EGN 8001011234 rent', details: 'NARRSECRET' }] });
        await importLines(c, b, { from: '2026-02-02', to: '2026-02-02', opening: '1300.00', closing: '1600.00', lines: [{ day: '2026-02-02', amount: '300,00', reference: 'EGN 8001011234 rent' }] });
        for (const table of ['ErpBankStatementLine', 'ErpBankMovement']) {
            const rows = await prisma.$queryRawUnsafe<Array<{ v: string }>>(`SELECT "paymentReference" AS v FROM "${table}" WHERE "tenantId" = $1`, w.T1);
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.filter((r) => !/^v[12]:/.test(r.v))).toEqual([]);
        }
        const audit = (await prisma.auditLog.findMany({ where: { tenantId: w.T1 } })).map((r) => JSON.stringify(r));
        expect(audit.length).toBeGreaterThan(0);
        for (const secret of ['8001011234', 'CONSENT-SECRET-9', 'NARRSECRET', IBAN_MAIN]) {
            expect([secret, audit.filter((r) => r.includes(secret))]).toEqual([secret, []]);
        }
        // And the application reads it back.
        expect((await listErpBankMovements(c, b.bookId)).items.map((m) => m.reference)).toContain('EGN 8001011234 rent');
    });

    test('a key rotation re-wraps every encrypted column, and changes nothing else', async () => {
        await connect();
        await importLines(await clerk(), b, { from: '2026-02-01', to: '2026-02-01', opening: '1000.00', closing: '1300.00', lines: [{ day: '2026-02-01', amount: '300,00', reference: 'K-1 rent' }] });
        for (const [table, column] of [
            ['ErpBankStatementLine', 'originalLineText'], ['ErpBankStatementLine', 'paymentReference'], ['ErpBankMovement', 'paymentReference'], ['ErpBankAccount', 'bankIdentifier'], ['ErpBankFeedConnection', 'feedGrantToken'],
        ]) {
            const [row] = await prisma.$queryRawUnsafe<Array<{ id: string; v: string }>>(`SELECT "id", "${column}" AS v FROM "${table}" WHERE "tenantId" = $1 AND "${column}" IS NOT NULL LIMIT 1`, w.T1);
            const set = (value: string) => prisma.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE "id" = $2`, value, row.id);
            // A row still under the master key, put there outside the triggers.
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE "id" = $2`, encryptField('x'), row.id);
            });
            // The master-key sweep writes v1 over v1; the workspace's own writes v2.
            expect(await set(encryptField('x'))).toBe(1);
            await expect(set('plain')).rejects.toThrow(/ERP_/);
            expect(await set(row.v.replace(/^v1:/, 'v2:'))).toBe(1);
            // Once under the workspace's own key, never back under the master key.
            await expect(set(encryptField('x'))).rejects.toThrow(/ERP_/);
            await expect(set('plain')).rejects.toThrow(/ERP_/);
        }
    });

    test('a command key belongs to the statement it was first sent with', async () => {
        const c = await clerk();
        const A = { from: '2026-02-11', to: '2026-02-11', opening: '10.00', closing: '20.00', lines: [{ day: '2026-02-11', amount: '10,00', id: 'LA' }] };
        const B = { from: '2026-02-12', to: '2026-02-12', opening: '20.00', closing: '30.00', lines: [{ day: '2026-02-12', amount: '10,00', id: 'LB' }] };
        await importLines(c, b, { ...A, commandId: 'key-aaaaaaaa' });
        await importLines(c, b, { ...B, commandId: 'key-bbbbbbbb' });
        expect(await reasonOf(importLines(c, b, { ...A, commandId: 'key-bbbbbbbb' }))).toBe('ERP_BANK_STATEMENT_KEY_REUSED');
        expect(await importLines(c, b, { ...B, commandId: 'key-bbbbbbbb' })).toMatchObject({ replayed: true });
    });
});

describe('a payment the bank sent back', () => {
    test('one that also used up a credit is unmatched, not returned', async () => {
        const c = await clerk();
        const { item } = await postedInvoice(prisma, c, b, 25000);
        await approve((await propose(await moved('2026-02-04', 10000, 'Z-0'), [{ kind: 'ON_ACCOUNT', customerId: b.customerId, accountCode: CODES.receivable, amount: '100.00' }])).id);
        const credit = await prisma.erpOpenItem.findFirstOrThrow({ where: { tenantId: w.T1, signedMinor: -10000 } });
        const paid = await propose(await moved('2026-02-05', 20000, 'Z-1'), [
            { kind: 'OPEN_ITEM', openItemId: item.id, amount: '300.00' }, { kind: 'OPEN_ITEM', openItemId: credit.id, amount: '-100.00' },
        ]);
        await approve(paid.id);
        const back = await moved('2026-02-06', -20000, 'Z-2');
        expect((await suggestErpBankMatches(c, back)).suggestions.filter((s) => s.kind === 'RETURN')).toEqual([]);
        expect(await reasonOf(propose(back, [{ kind: 'RETURN', returnsMatchId: paid.id }]))).toBe('ERP_BANK_RETURN_NOT_WHOLE');
    });

    test('sent back and asked to be unmatched at the same moment, only one of the two happens', async () => {
        const [c, o] = [await clerk(), await owner()];
        const { item } = await postedInvoice(prisma, c, b, 25000);
        const paid = await propose(await moved('2026-02-05', 30000, 'Z-1'), [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '300.00' }]);
        await approve(paid.id);
        const back = await propose(await moved('2026-02-06', -30000, 'Z-2'), [{ kind: 'RETURN', returnsMatchId: paid.id }]);
        // Holds the return open long enough for the other request to meet it.
        await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_slow_return() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."commandId" LIKE 'bank-return:%' THEN PERFORM pg_sleep(1); END IF; RETURN NEW; END $$`);
        await prisma.$executeRawUnsafe('CREATE OR REPLACE TRIGGER test_slow_return BEFORE INSERT ON "ErpAllocation" FOR EACH ROW EXECUTE FUNCTION test_slow_return()');
        try {
            const returning = reasonOf(approveErpBankMatch(o, back.id, { expectedVersion: 1 }));
            await new Promise((r) => setTimeout(r, 600));
            const asking = reasonOf(requestErpBankUnmatch(c, paid.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-03-02' }));
            expect((await Promise.all([returning, asking])).filter((x) => /^ERP_/.test(x))).toHaveLength(1);
        } finally {
            await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_slow_return ON "ErpAllocation"');
            await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_slow_return()');
        }
        expect(await getErpBankMatch(c, paid.id)).toMatchObject({ status: 'RETURNED' });
        expect(await tie()).toMatchObject({ ledgerBalance: '1000.00', unexplained: '0.00' });
    });
});

describe('days, currencies and size', () => {
    test('a payment found after its month was closed posts on the first open day', async () => {
        const [c, o] = [await clerk(), await owner()];
        const movementId = await moved('2026-01-15', 1000, 'K-1');
        const january = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { tenantId: w.T1, periodCode: '2026-01' } });
        await closeErpFiscalPeriod(o, january.id, { expectedVersion: january.version });
        const targets: ErpBankMatchInput['targets'] = [{ kind: 'OTHER', accountCode: CODES.transit, amount: '10.00' }];
        // Named, a closed day is refused; not named, the reviewer sees the day it takes.
        expect(await reasonOf(propose(movementId, targets, { entryDay: '2026-01-20' }))).toBe('ERP_PERIOD_CLOSED');
        const match = await propose(movementId, targets);
        expect(match.entryDay).toBe('2026-02-01');
        expect((await approveErpBankMatch(o, match.id, { expectedVersion: 1 })).match.status).toBe('APPROVED');
        await requestErpBankUnmatch(c, match.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-02-02' });
    });

    test('five thousand lines are read, and the same five thousand again wait rather than double', async () => {
        const c = await clerk();
        const rows = (reference: boolean): FileLine[] => Array.from({ length: 5000 }, (_, i) => ({ day: '2026-02-01', amount: '1,00', ...(reference ? { reference: `R${i}` } : {}), details: 'x'.repeat(30), payer: 'P' }));
        const s = { from: '2026-02-01', to: '2026-02-01', opening: '1000.00', closing: '6000.00' };
        expect((await importLines(c, b, { ...s, lines: rows(true) })).counts).toMatchObject({ new: 5000 });
        expect((await importLines(c, b, { ...s, lines: rows(false) })).counts).toMatchObject({ new: 0, review: 5000 });
        expect(await prisma.erpBankMovement.count({ where: { tenantId: w.T1 } })).toBe(5000);
        // A person is shown the nearest, and told how many more there are.
        const [line] = (await listErpBankReviewLines(c, b.bankAccountId)).items;
        expect([line.candidates.length, line.moreCandidates]).toEqual([20, 4980]);
        await decideErpBankLine(c, line.id, { decision: 'DISTINCT', seenMovementIds: line.candidates.map((x) => x.id) });
    });
});

describe('a book opened with another currency on the bank account', () => {
    beforeAll(() => { opening = undefined; });
    afterAll(() => { opening = '1000.00'; });

    test('dollars booked on a euro bank account keep it from reconciling, and are named', async () => {
        const [c, o] = [await clerk(), await owner()];
        const other = await importErpOpening(c, b.bookId, {
            entryDate: '2026-01-01',
            lines: [{ accountCode: CODES.bank, side: 'DEBIT', amount: '500.00', currency: 'USD', rate: '0.9' }, { accountCode: CODES.capital, side: 'CREDIT', amount: '450.00' }],
        });
        await postErpJournal(o, other.id, { expectedVersion: other.version });
        await importLines(c, b, { from: '2026-02-01', to: '2026-02-05', opening: '0.00', closing: '0.00', lines: [] });
        const r = await tie();
        expect(r.otherCurrencyLines).toBe(1);
        expect(r.state).not.toBe('RECONCILED');
    });
});

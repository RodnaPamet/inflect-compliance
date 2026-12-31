/**
 * P20 — THE MONTH CLOSE READS THE BANK (Inflect Business), against the real
 * database with row-level security live.
 *
 * What it carries: an account whose statements are in ERP is compared with
 * what the bank says it held on the month's last day, and nobody states its
 * balance; whatever the bank still waits for holds the month, by name; an
 * account without statements still needs a stated balance; and a month the
 * bank moved money in closes only through its close, for the service and for
 * any other writer. A close names ledger accounts, so somebody who may not
 * see the bank can still read it.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { bankTables, cmd, grantRestricted, ibanOf, importLines, MAPPING, type FileLine } from '../helpers/erp-bank-fixture';
import { closeCommand, closeLine, closeWorld, lockPeriodForTest, type CloseCompany } from '../helpers/erp-close';
import { runInTenantContext } from '@/lib/db-context';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { importErpOpening, postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { BANK_MOVEMENTS_IN_BOOKS } from '@/app-layer/usecases/erp/bank-in-books';
import { createErpBankAccount, createErpBankProfile, updateErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { decideErpBankLine, listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readCloseScopeInTx } from '@/app-layer/usecases/erp/close/scope';
import { readBankInTx } from '@/app-layer/usecases/erp/close/sources/bank';
import { readUnpostedInTx } from '@/app-layer/usecases/erp/close/sources/unposted';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcb', { explicitT1: true });
const cw = closeWorld(prisma, w);

let accountNo = 0;
interface Bank { bankAccountId: string; profileId: string }

async function bankOn(c: CloseCompany, ledgerAccountCode = '503', currency = 'EUR'): Promise<Bank> {
    accountNo += 1;
    const account = await createErpBankAccount(c.clerk, c.bookId, {
        label: `Account ${accountNo}`, identifierKind: 'IBAN', identifier: ibanOf('BG', `BNBG9661102040${String(accountNo).padStart(4, '0')}`), currency, ledgerAccountCode,
    });
    const profile = await createErpBankProfile(c.clerk, c.bookId, { label: `Profile ${accountNo}`, mapping: MAPPING });
    return { bankAccountId: account.id, profileId: profile.id };
}
const statement = (c: CloseCompany, bank: Bank, from: string, to: string, opening: string, closing: string, lines: readonly FileLine[] = []) =>
    importLines(c.clerk, bank, { from, to, opening, closing, lines });

/** The movement the bank named `id`, accounted as a cost on `day`. */
async function proposeCost(c: CloseCompany, id: string, amount: string, entryDay?: string) {
    const movement = await prisma.erpBankMovement.findFirstOrThrow({ where: { bookId: c.bookId, externalTransactionId: id } });
    const { match } = await proposeErpBankMatch(c.clerk, c.bookId, {
        commandId: cmd(), movements: [{ movementId: movement.id }], targets: [{ kind: 'OTHER', accountCode: '602', amount }], ...(entryDay ? { entryDay } : {}),
    });
    return match;
}
async function bookCost(c: CloseCompany, id: string, amount: string, entryDay?: string) {
    const match = await proposeCost(c, id, amount, entryDay);
    return approveErpBankMatch(c.owner, match.id, { expectedVersion: match.version });
}

const inMonth = async (c: CloseCompany, periodCode: string, read: typeof readBankInTx) =>
    runInTenantContext(c.reader, async (db) => read(db, await readCloseScopeInTx(db, w.T1, c.bookId, periodCode)));
async function bankOf(c: CloseCompany, periodCode: string) {
    const r = await inMonth(c, periodCode, readBankInTx);
    return {
        agrees: r.agrees, watermark: r.watermark,
        figures: r.figures.map((f) => `${f.figure} ${f.accountCode} ${f.currency} ${f.ledgerMinor} ${f.sourceMinor}`),
        blockers: r.blockers.map((b) => `${b.code} ${b.ref ?? '-'}`),
    };
}
const unpostedOf = async (c: CloseCompany, periodCode: string) =>
    (await inMonth(c, periodCode, readUnpostedInTx)).blockers.filter((b) => b.code.startsWith('BANK_')).map((b) => `${b.code} ${b.ref}`);
const state = (c: CloseCompany, periodCode: string, asOfDay: string, accountCode: string, balance: string) => importErpCloseBalances(c.owner, {
    bookId: c.bookId, periodCode, sourceCode: 'BANK', asOfDay, balances: [{ accountCode, balance }], pending: [], evidenceReference: 'Bank letter', commandId: closeCommand(),
});

beforeAll(async () => {
    await w.setUp();
    for (const who of ['owner', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.bank_view']);
});
afterAll(async () => {
    await cw.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});

describe('what the close reads from the statements', () => {
    let c: CloseCompany;
    let bank: Bank;
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02', '2026-03', '2026-04']);
        await c.post('2026-01-05', [closeLine('503', 'DEBIT', '500.00'), closeLine('101', 'CREDIT', '500.00')], 'BANK');
        bank = await bankOn(c);
    });

    it('asks for a stated balance until the first statement is in', async () => {
        expect(await bankOf(c, '2026-01')).toMatchObject({ agrees: false, blockers: ['IMPORT_MISSING -'] });
        await statement(c, bank, '2026-01-05', '2026-01-31', '500.00', '470.00', [{ day: '2026-01-20', amount: '-30,00', id: 'C1' }]);
        expect(await bankOf(c, '2026-01')).toMatchObject({
            agrees: false, figures: ['BANK_STATEMENT_BALANCE 503 EUR 50000 47000'], blockers: ['BANK_TRANSACTIONS_OPEN 503'],
        });
    });

    it('refuses a balance stated for an account it reads', async () => {
        expect(await reasonOf(state(c, '2026-01', '2026-01-31', '503', '470.00'))).toBe('ERP_CLOSE_IMPORT_RECONCILED');
    });

    it('waits for the approval of a match, and agrees once it is posted', async () => {
        const match = await proposeCost(c, 'C1', '-30.00');
        expect(await unpostedOf(c, '2026-01')).toEqual(['BANK_MATCH_NOT_APPROVED 2026-01-20']);
        const before = (await bankOf(c, '2026-01')).watermark;
        await approveErpBankMatch(c.owner, match.id, { expectedVersion: match.version });
        expect(await unpostedOf(c, '2026-01')).toEqual([]);
        const after = await bankOf(c, '2026-01');
        expect(after).toMatchObject({ agrees: true, figures: ['BANK_STATEMENT_BALANCE 503 EUR 47000 47000'], blockers: [] });
        expect(after.watermark).not.toBe(before);
    });

    it('waits for an undo somebody asked for', async () => {
        const match = await prisma.erpBankMatch.findFirstOrThrow({ where: { bookId: c.bookId } });
        const { match: asked } = await requestErpBankUnmatch(c.clerk, match.id, { expectedVersion: match.version, unmatchCode: 'WRONG_ITEM', unmatchDay: '2026-01-31' });
        expect(await unpostedOf(c, '2026-01')).toEqual(['BANK_UNMATCH_NOT_APPROVED 2026-01-31']);
        await decideErpBankUnmatch(c.owner, asked.id, { expectedVersion: asked.version, decision: 'DECLINE' });
        expect(await unpostedOf(c, '2026-01')).toEqual([]);
    });

    it('names a month no statement reaches, and a statement missing in between', async () => {
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: false, figures: [], blockers: ['BANK_STATEMENT_MISSING 503'] });
        await statement(c, bank, '2026-02-10', '2026-03-10', '465.00', '435.00', [
            { day: '2026-02-15', amount: '-20,00', id: 'C2' }, { day: '2026-03-05', amount: '-10,00', id: 'C3' },
        ]);
        await bookCost(c, 'C2', '-20.00');
        // The statement runs into March: what it moved there is taken off February's balance.
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: false, figures: ['BANK_STATEMENT_BALANCE 503 EUR 45000 44500'], blockers: ['BANK_STATEMENT_GAP 503'] });
        await statement(c, bank, '2026-02-01', '2026-02-09', '470.00', '465.00', [{ day: '2026-02-03', amount: '-5,00', id: 'C4' }]);
        await bookCost(c, 'C4', '-5.00');
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: true, figures: ['BANK_STATEMENT_BALANCE 503 EUR 44500 44500'], blockers: [] });
    });

    it('counts a transaction booked in a later month as open in its own', async () => {
        await statement(c, bank, '2026-03-11', '2026-03-31', '435.00', '425.00', [{ day: '2026-03-20', amount: '-10,00', id: 'C5' }]);
        await bookCost(c, 'C3', '-10.00', '2026-04-02');
        await bookCost(c, 'C5', '-10.00');
        expect(await bankOf(c, '2026-03')).toMatchObject({ agrees: false, figures: ['BANK_STATEMENT_BALANCE 503 EUR 43500 42500'], blockers: ['BANK_TRANSACTIONS_OPEN 503'] });
    });

    it('says what the books held of a transaction on any day', async () => {
        const booked = async (day: string) => (await prisma.$queryRawUnsafe<{ inBooks: unknown; postedLater: boolean }[]>(
            `SELECT x."inBooks", x."postedLater" FROM (${BANK_MOVEMENTS_IN_BOOKS}) x JOIN "ErpBankMovement" m ON m."id" = x."id" WHERE m."externalTransactionId" = 'C3'`,
            w.T1, bank.bankAccountId, day,
        )).map((r) => [String(r.inBooks), r.postedLater]);
        expect(await booked('2026-03-04')).toEqual([]);
        expect(await booked('2026-03-31')).toEqual([['0', true]]);
        expect(await booked('2026-04-02')).toEqual([['-1000', false]]);
    });
});

describe('accounts of every kind', () => {
    it('holds a month for a line nobody decided', async () => {
        const c = await cw.company(['2026-01']);
        const bank = await bankOn(c);
        await c.post('2026-01-02', [closeLine('503', 'DEBIT', '100.00'), closeLine('101', 'CREDIT', '100.00')], 'BANK');
        const line = { day: '2026-01-10', amount: '-5,00', reference: 'FEE' };
        await statement(c, bank, '2026-01-01', '2026-01-15', '100.00', '95.00', [line]);
        const other = { ...bank, profileId: (await createErpBankProfile(c.clerk, c.bookId, { label: 'Second mapping', mapping: { ...MAPPING, headerLine: 1, delimiter: ';' } })).id };
        await statement(c, other, '2026-01-10', '2026-01-31', '100.00', '95.00', [line]);
        const waiting = await listErpBankReviewLines(c.clerk, bank.bankAccountId);
        const lines = waiting.items;
        expect(lines).toHaveLength(1);
        expect((await bankOf(c, '2026-01')).blockers).toContain('BANK_LINES_UNDECIDED 503');
        await decideErpBankLine(c.clerk, lines[0].id, { decision: 'SAME', movementId: lines[0].candidates[0].id });
        expect((await bankOf(c, '2026-01')).blockers).not.toContain('BANK_LINES_UNDECIDED 503');
    });

    it('reads what the bank sends and still asks for what it does not', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        await createErpAccount(c.owner, c.bookId, { code: '504', label: 'Second bank', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', effectiveFrom: '2026-01-01' });
        for (const [code, amount] of [['503', '80.00'], ['504', '20.00']] as const) {
            await c.post('2026-01-02', [closeLine(code, 'DEBIT', amount), closeLine('101', 'CREDIT', amount)], 'BANK');
        }
        // Both were stated before the first statement arrived.
        const early = await importErpCloseBalances(c.owner, {
            bookId: c.bookId, periodCode: '2026-01', sourceCode: 'BANK', asOfDay: '2026-01-31', pending: [], evidenceReference: 'Bank letter', commandId: closeCommand(),
            balances: [{ accountCode: '503', balance: '79.00' }, { accountCode: '504', balance: '20.00' }],
        });
        await decideErpCloseImport(c.controller, c.bookId, early.id, { decision: 'APPROVE', expectedVersion: 1 });
        const bank = await bankOn(c);
        await statement(c, bank, '2026-01-02', '2026-01-31', '80.00', '80.00');
        // The stated 79.00 no longer counts: the account is read from its statement.
        expect(await bankOf(c, '2026-01')).toMatchObject({
            agrees: true, blockers: [], figures: ['BANK_STATEMENT_BALANCE 503 EUR 8000 8000', 'ACCOUNT_BALANCE 504 EUR 2000 2000'],
        });
        await statement(c, bank, '2026-02-01', '2026-02-28', '80.00', '80.00');
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: false, blockers: ['IMPORT_MISSING -'] });
        const later = await state(c, '2026-02', '2026-02-28', '504', '20.00');
        await decideErpCloseImport(c.controller, c.bookId, later.id, { decision: 'APPROVE', expectedVersion: 1 });
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: true });
    });

    it('counts a closed account its last statement left empty as zero', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        const bank = await bankOn(c);
        await statement(c, bank, '2026-01-01', '2026-01-31', '0.00', '0.00');
        expect(await bankOf(c, '2026-02')).toMatchObject({ blockers: ['BANK_STATEMENT_MISSING 503'] });
        await updateErpBankAccount(c.clerk, bank.bankAccountId, { expectedVersion: 1, close: true });
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: true, figures: ['BANK_STATEMENT_BALANCE 503 EUR 0 0'] });
    });

    it('reads a dollar account in dollars, and names an entry in another currency', async () => {
        const c = await cw.company(['2026-01']);
        await createErpAccount(c.owner, c.bookId, { code: '505', label: 'Dollar bank', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', effectiveFrom: '2026-01-01' });
        const bank = await bankOn(c, '505', 'USD');
        await c.post('2026-01-02', [{ accountCode: '505', side: 'DEBIT', amount: '100.00', currency: 'USD', rate: '0.9' }, closeLine('101', 'CREDIT', '90.00')], 'BANK');
        await statement(c, bank, '2026-01-02', '2026-01-31', '100.00', '100.00');
        expect(await bankOf(c, '2026-01')).toMatchObject({ agrees: true, figures: ['BANK_STATEMENT_BALANCE 505 USD 10000 10000'] });
        await c.post('2026-01-03', [closeLine('505', 'DEBIT', '1.00'), closeLine('702', 'CREDIT', '1.00')], 'BANK');
        expect(await bankOf(c, '2026-01')).toMatchObject({ agrees: false, blockers: ['BANK_OTHER_CURRENCY 505'] });
    });

    it('does not ask again for what the opening balances already hold', async () => {
        const c = await cw.company(['2026-01', '2026-02', '2026-03']);
        const bank = await bankOn(c);
        await statement(c, bank, '2026-01-01', '2026-01-31', '10.00', '40.00', [{ day: '2026-01-10', amount: '30,00', id: 'O1' }]);
        expect((await bankOf(c, '2026-01')).blockers).toEqual(['BANK_TRANSACTIONS_OPEN 503']);
        const opening = await importErpOpening(c.clerk, c.bookId, { entryDate: '2026-02-01', lines: [closeLine('503', 'DEBIT', '40.00'), closeLine('101', 'CREDIT', '40.00')] });
        const posted = await postErpJournal(c.owner, opening.id, { expectedVersion: opening.version });
        await statement(c, bank, '2026-02-01', '2026-02-28', '40.00', '40.00');
        // January is before the books began: the bank is not read for it.
        expect((await bankOf(c, '2026-01')).figures).toEqual([]);
        expect(await bankOf(c, '2026-02')).toMatchObject({ agrees: true, blockers: [] });
        const reversal = await reverseErpJournal(c.clerk, posted.id, { commandId: cmd(), entryDate: '2026-02-01' });
        await postErpJournal(c.owner, reversal.id, { expectedVersion: reversal.version });
        expect((await bankOf(c, '2026-02')).blockers).toEqual(['BANK_TRANSACTIONS_OPEN 503']);
    });
});

describe('closing the month', () => {
    it('closes it only through its close, whoever writes', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        const bank = await bankOn(c);
        // In and out again on one day: the ledger is empty and the bank holds nothing, yet two transactions wait.
        await statement(c, bank, '2026-01-01', '2026-01-31', '0.00', '0.00', [{ day: '2026-01-10', amount: '30,00', id: 'M1' }, { day: '2026-01-10', amount: '-30,00', id: 'M2' }]);
        const january = await c.period('2026-01');
        expect(await reasonOf(closeErpFiscalPeriod(c.owner, january.id, { expectedVersion: january.version }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await expect(prisma.erpFiscalPeriod.update({
            where: { id: january.id }, data: { status: 'CLOSED', version: { increment: 1 }, closedAt: new Date(), closedByUserId: w.user.owner },
        })).rejects.toThrow(/ERP_PERIOD_NEEDS_CLOSE_RUN/);

        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() });
        await c.signAll(run.id);
        const item = (await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'BANK');
        expect(item?.itemStatus).not.toBe('SIGNED');
        await bookCost(c, 'M1', '30.00');
        await bookCost(c, 'M2', '-30.00');
    });

    it('closes a month the bank agrees with, from its first statement to its lock', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        const bank = await bankOn(c);
        await c.post('2026-01-02', [closeLine('503', 'DEBIT', '60.00'), closeLine('101', 'CREDIT', '60.00')], 'BANK');
        await statement(c, bank, '2026-01-02', '2026-01-31', '60.00', '45.00', [{ day: '2026-01-10', amount: '-15,00', id: 'L1' }]);
        await bookCost(c, 'L1', '-15.00');
        await c.closeMonth('2026-01');
        expect((await c.period('2026-01')).status).toBe('CLOSED');
        // A month the bank says nothing about still closes in one step.
        const february = await c.period('2026-02');
        expect(await reasonOf(closeErpFiscalPeriod(c.owner, february.id, { expectedVersion: february.version }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await statement(c, bank, '2026-02-01', '2026-02-28', '45.00', '45.00');
        expect(await closeErpFiscalPeriod(c.owner, february.id, { expectedVersion: february.version })).toMatchObject({ status: 'CLOSED' });
        await expect(lockPeriodForTest(prisma, february.id, w.user.owner)).resolves.toBeUndefined();
    });
});

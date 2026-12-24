/**
 * WHAT ERP BANK RECONCILIATION REFUSES (Inflect Business P20), against the
 * real database with row-level security live. The other bank suites prove what
 * happens when the input is right; this one asks what a wrong, stale, repeated
 * or foreign input does. The answer is always the same shape: a refusal with a
 * reason a screen can act on, a 404 for a record that is not there, and not one
 * row written.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import {
    bankBook, bankFile, bankTables, cmd, CODES, IBAN_MAIN, ibanOf, importLines, MAPPING, postedInvoice, type BankBook, type FileLine,
} from '../helpers/erp-bank-fixture';
import {
    createErpBankAccount, createErpBankProfile, ERP_BANK_ACCOUNTS_MAX, ERP_BANK_PROFILES_MAX, listErpBankAccounts, listErpBankProfiles, updateErpBankAccount, updateErpBankProfile,
    type ErpBankAccountInput,
} from '@/app-layer/usecases/erp/bank-accounts';
import {
    ERP_MATCH_PARTS_MAX, getErpBankMatch, listErpBankMatches, listErpBankMovements, proposeErpBankMatch, readErpBankMatchProposalTarget, rejectErpBankMatch, type ErpBankMatchInput,
} from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch, decideErpBankUnmatch, requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import {
    decideErpBankLine, getErpBankStatement, importErpBankStatement, listErpBankReviewLines, listErpBankStatements, markErpBankDuplicate, previewErpBankStatement, separateErpBankLine,
} from '@/app-layer/usecases/erp/bank-statements';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { listErpOpenItems } from '@/app-layer/usecases/erp/open-items';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpbr');
let b: BankBook;
/** A second book of the same workspace: its records are never this book's. */
let other: BankBook;
const IBAN_OTHER = ibanOf('BG', 'BNBG96611020349001');

beforeAll(async () => {
    await w.setUp();
    b = await bankBook(prisma, w, { opening: '1000.00' });
    other = await bankBook(prisma, w, { code: 'OTHER', beside: { book: b, ibans: [IBAN_OTHER, ibanOf('BG', 'BNBG96611020349002')] } });
});
afterAll(async () => {
    await w.tearDown(bankTables(prisma));
    await prisma.$disconnect();
});

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const NOWHERE = 'cl0000000000000000000000x';
const TOO_LONG = 'x'.repeat(65);
const text = (minor: number) => (minor / 100).toFixed(2);

/** Each bank account's own running balance, so every synthetic statement adds up. */
const balance = new Map<string, number>();
async function brought(line: Omit<FileLine, 'day'> & { day?: string }, on: { bankAccountId: string; profileId: string } = b) {
    const day = line.day ?? '2026-02-10';
    const minor = Math.round(Number(line.amount.replace(',', '.')) * 100);
    const before = balance.get(on.bankAccountId) ?? 0;
    const s = await importLines(await clerk(), on, { from: day, to: day, opening: text(before), closing: text(before + minor), lines: [{ ...line, day, id: line.id ?? cmd() }] });
    balance.set(on.bankAccountId, before + minor);
    return prisma.erpBankStatementLine.findFirstOrThrow({ where: { statementId: s.statement.id } });
}
const moved = async (...args: Parameters<typeof brought>) => (await brought(...args)).movementId as string;
const propose = async (input: Partial<ErpBankMatchInput>, bookId = b.bookId) =>
    (await proposeErpBankMatch(await clerk(), bookId, { commandId: cmd(), movements: [], targets: [], ...input })).match;
const refusedMatch = async (input: Partial<ErpBankMatchInput>, bookId?: string) => reasonOf(propose(input, bookId));
const onAccount = (movementId: string, amount: string) => ({ movements: [{ movementId }], targets: [{ kind: 'ON_ACCOUNT' as const, customerId: b.customerId, accountCode: CODES.receivable, amount }] });

describe('a bank account', () => {
    const good: ErpBankAccountInput = { label: 'Third', identifierKind: 'LOCAL', identifier: '12345678', currency: 'EUR', ledgerAccountCode: CODES.bank };

    test.each<[string, Partial<Record<keyof ErpBankAccountInput, unknown>>, string]>([
        ['no label', { label: undefined }, 'ERP_FIELD_INVALID'],
        ['a label of markup alone', { label: '<b></b>' }, 'ERP_FIELD_INVALID'],
        ['a label over 80 characters', { label: 'x'.repeat(81) }, 'ERP_FIELD_INVALID'],
        ['a number that is not text', { identifier: 12345678 }, 'ERP_FIELD_INVALID'],
        ['an IBAN whose check digits are wrong', { identifierKind: 'IBAN', identifier: IBAN_MAIN.replace(/^(..)(..)/, '$100') }, 'ERP_BANK_IDENTIFIER_INVALID'],
        ['a local number too short', { identifier: '123' }, 'ERP_BANK_IDENTIFIER_INVALID'],
        ['a local number too long', { identifier: '1'.repeat(35) }, 'ERP_BANK_IDENTIFIER_INVALID'],
        ['a kind nobody knows', { identifierKind: 'CARD' }, 'ERP_BANK_IDENTIFIER_INVALID'],
        ['a currency that is not text', { currency: 975 }, 'ERP_FIELD_INVALID'],
        ['a currency of four letters', { currency: 'EURO' }, 'ERP_FIELD_INVALID'],
        ['no ledger account', { ledgerAccountCode: undefined }, 'ERP_ACCOUNT_UNKNOWN'],
        ['a ledger account that keeps no bank', { ledgerAccountCode: CODES.revenue }, 'ERP_BANK_LEDGER_ACCOUNT'],
        ['a ledger account kept in another currency', { ledgerAccountCode: CODES.bankUsd }, 'ERP_BANK_LEDGER_ACCOUNT'],
        ['a ledger account another bank account has', {}, 'ERP_BANK_ACCOUNT_EXISTS'],
    ])('is not connected with %s', async (_name, change, reason) => {
        expect(await reasonOf(createErpBankAccount(await clerk(), b.bookId, { ...good, ...change } as ErpBankAccountInput))).toBe(reason);
        expect((await listErpBankAccounts(await clerk(), b.bookId, { includeClosed: true })).items).toHaveLength(2);
    });

    test('of a record that is not there is a 404, whatever is asked', async () => {
        for (const id of [NOWHERE, TOO_LONG]) {
            expect(await reasonOf(createErpBankAccount(await clerk(), id, good))).toBe('status-404');
            expect(await reasonOf(listErpBankAccounts(await clerk(), id))).toBe('status-404');
            expect(await reasonOf(listErpBankProfiles(await clerk(), id))).toBe('status-404');
            expect(await reasonOf(updateErpBankAccount(await clerk(), id, { expectedVersion: 1, label: 'x' }))).toBe('status-404');
            expect(await reasonOf(updateErpBankProfile(await clerk(), id, { expectedVersion: 1, label: 'x' }))).toBe('status-404');
        }
    });

    test('changes one thing at a time, from the version on screen', async () => {
        const change = async (input: Parameters<typeof updateErpBankAccount>[2], id = other.usdAccountId) => updateErpBankAccount(await clerk(), id, input);
        expect(await reasonOf(change({ expectedVersion: 1 }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(change({ expectedVersion: 1, reopen: true, close: true }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(change({ expectedVersion: 1, reopen: true, label: 'New' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(change({ expectedVersion: 1, reopen: true }))).toBe('ERP_BANK_ACCOUNT_OPEN');
        expect(await reasonOf(change({ expectedVersion: 9, label: 'New' }))).toBe('ERP_STALE_VERSION');
        // Closed with a new name in one go, then nothing but a reopening is taken.
        expect(await change({ expectedVersion: 1, label: 'Old dollars', close: true })).toMatchObject({ status: 'CLOSED', label: 'Old dollars', version: 2 });
        expect(await reasonOf(change({ expectedVersion: 2, label: 'New' }))).toBe('ERP_BANK_ACCOUNT_CLOSED');
        // Its ledger account went to another bank account meanwhile.
        const next = await createErpBankAccount(await clerk(), other.bookId, { label: 'Dollars two', identifierKind: 'LOCAL', identifier: 'US-0002', currency: 'usd', ledgerAccountCode: CODES.bankUsd });
        expect(next).toMatchObject({ currency: 'USD', identifierTail: '0002' });
        expect(await reasonOf(change({ expectedVersion: 2, reopen: true }))).toBe('ERP_BANK_ACCOUNT_EXISTS');
        await change({ expectedVersion: 1, close: true }, next.id);
        expect(await change({ expectedVersion: 2, reopen: true })).toMatchObject({ status: 'ACTIVE', closedAt: null });
    });

    test('that holds statements is reopened, never connected a second time', async () => {
        await brought({ amount: '5,00' }, { bankAccountId: other.bankAccountId, profileId: other.profileId });
        await updateErpBankAccount(await clerk(), other.bankAccountId, { expectedVersion: 1, close: true });
        const again = { ...good, identifierKind: 'IBAN' as const, identifier: IBAN_OTHER };
        expect(await reasonOf(createErpBankAccount(await clerk(), other.bookId, again))).toBe('ERP_BANK_ACCOUNT_CLOSED_HOLDS_STATEMENTS');
        await updateErpBankAccount(await clerk(), other.bankAccountId, { expectedVersion: 2, reopen: true });
    });
});

describe('a mapping profile', () => {
    test('is refused without the columns it needs, and only what is known is kept', async () => {
        const make = async (label: string, mapping: Record<string, unknown>) => createErpBankProfile(await clerk(), b.bookId, { label, mapping: { ...MAPPING, ...mapping } as typeof MAPPING });
        expect(await reasonOf(make('A', { columns: undefined }))).toBe('ERP_BANK_MAPPING_INVALID');
        expect(await reasonOf(make('A', { amountStyle: 'INDICATOR', columns: { bookingDay: 'Date', amount: 'Amount', indicator: 'D/C' } }))).toBe('ERP_BANK_MAPPING_INVALID');
        const kept = await make('With a sign column', { amountStyle: 'INDICATOR', debitIndicator: ' D ', columns: { bookingDay: ' Date ', amount: 'Amount', indicator: 'D/C', payer: '  ' } });
        expect(kept.mapping).toMatchObject({ debitIndicator: 'D', columns: { bookingDay: 'Date', amount: 'Amount', indicator: 'D/C' } });
        expect(kept.mapping.columns).not.toHaveProperty('payer');
        expect(await reasonOf(make('with a SIGN column', {}))).toBe('ERP_BANK_PROFILE_EXISTS');
        const rename = async (label: string, expectedVersion: number) => updateErpBankProfile(await clerk(), kept.id, { expectedVersion, label });
        expect(await reasonOf(rename('synthetic BANK', 1))).toBe('ERP_BANK_PROFILE_EXISTS');
        expect(await reasonOf(rename('Renamed', 4))).toBe('ERP_STALE_VERSION');
        // A new name alone leaves the mapping, and its hash, as they were.
        expect(await rename('Renamed', 1)).toMatchObject({ label: 'Renamed', version: 2, mappingHash: kept.mappingHash });
        expect(await updateErpBankProfile(await clerk(), kept.id, { expectedVersion: 2, archive: true })).toMatchObject({ status: 'ARCHIVED' });
        expect(await reasonOf(rename('Back', 3))).toBe('ERP_BANK_PROFILE_ARCHIVED');
    });
});

describe('a statement', () => {
    const file = [{ day: '2026-03-02', amount: '10,00', id: 'ST-1' }];
    const good = { from: '2026-03-02', to: '2026-03-02', opening: '0', closing: '10.00', lines: file };

    test.each<[string, Partial<typeof good>, string]>([
        ['a first day that is no day', { from: '2026-02-30' }, 'ERP_FIELD_INVALID'],
        ['a last day that is no day', { to: 'March' }, 'ERP_FIELD_INVALID'],
        ['its days the wrong way round', { from: '2026-03-03' }, 'ERP_FIELD_INVALID'],
        ['more than a year', { from: '2025-01-01' }, 'ERP_FIELD_INVALID'],
        ['a line outside its days', { from: '2026-03-01', to: '2026-03-01' }, 'ERP_BANK_LINE_OUTSIDE'],
        ['an opening balance with three decimals', { opening: '0.001' }, 'ERP_AMOUNT_PRECISION'],
        ['a closing balance that is not a number', { closing: 'ten' }, 'ERP_AMOUNT_PRECISION'],
        ['balances that do not add up', { closing: '11.00' }, 'ERP_BANK_STATEMENT_UNBALANCED'],
        ['one bank id on two lines', { closing: '20.00', lines: [...file, ...file] }, 'ERP_BANK_ID_REPEATED'],
    ])('is not read with %s', async (_name, change, reason) => {
        expect(await reasonOf(importLines(await clerk(), { bankAccountId: b.usdAccountId, profileId: b.profileId }, { ...good, ...change }))).toBe(reason);
        expect(await prisma.erpBankStatement.count({ where: { bankAccountId: b.usdAccountId } })).toBe(0);
    });

    test('is read with its own book\'s mapping, and a preview refuses what an import would', async () => {
        const read = { commandId: cmd(), profileId: other.profileId, periodFrom: good.from, periodTo: good.to, opening: good.opening, closing: good.closing, bytes: bankFile(file) };
        expect(await reasonOf(importErpBankStatement(await clerk(), b.usdAccountId, read))).toBe('status-404');
        expect(await reasonOf(previewErpBankStatement(await clerk(), b.usdAccountId, { ...read, profileId: TOO_LONG }))).toBe('status-404');
        expect(await reasonOf(previewErpBankStatement(await clerk(), b.usdAccountId, { ...read, profileId: b.profileId, bytes: new Uint8Array() }))).toBe('ERP_BANK_FILE_EMPTY');
    });

    test('is read back a page of lines at a time', async () => {
        const account = { bankAccountId: other.usdAccountId, profileId: other.profileId };
        const lines = [1, 2, 3].map((n) => ({ day: '2026-03-04', amount: `${n},00`, id: `PG-${n}` }));
        const { statement } = await importLines(await clerk(), account, { from: '2026-03-04', to: '2026-03-04', opening: '0', closing: '6.00', lines });
        const first = await getErpBankStatement(await clerk(), statement.id, { limit: 2 });
        expect(first.lines).toHaveLength(2);
        expect(first.nextLine).not.toBeNull();
        const rest = await getErpBankStatement(await clerk(), statement.id, { limit: 2, afterLine: first.nextLine as number });
        expect(rest).toMatchObject({ nextLine: null });
        expect(rest.lines).toHaveLength(1);
        for (const id of [NOWHERE, TOO_LONG]) expect(await reasonOf(getErpBankStatement(await clerk(), id))).toBe('status-404');
        expect((await listErpBankStatements(await clerk(), other.usdAccountId, { cursor: TOO_LONG })).items).toHaveLength(1);
        const { statement: later } = await importLines(await clerk(), account, { from: '2026-03-05', to: '2026-03-05', opening: '6.00', closing: '7.00', lines: [{ day: '2026-03-05', amount: '1,00', id: 'PG-4' }] });
        const page = await listErpBankStatements(await clerk(), other.usdAccountId, { limit: 1 });
        expect(page.items.map((s) => s.id)).toEqual([later.id]);
        expect((await listErpBankStatements(await clerk(), other.usdAccountId, { limit: 1, cursor: page.nextCursor as string })).items.map((s) => s.id)).toEqual([statement.id]);
    });
});

describe('a line and a transaction', () => {
    test('are decided only while something waits, and only as something they could be', async () => {
        const line = await brought({ amount: '7,00', day: '2026-02-11' });
        for (const id of [NOWHERE, TOO_LONG]) {
            expect(await reasonOf(decideErpBankLine(await clerk(), id, { decision: 'DISTINCT' }))).toBe('status-404');
            expect(await reasonOf(separateErpBankLine(await owner(), id))).toBe('status-404');
            expect(await reasonOf(markErpBankDuplicate(await owner(), id, { duplicateOfMovementId: null }))).toBe('status-404');
        }
        expect(await reasonOf(decideErpBankLine(await clerk(), line.id, { decision: 'MAYBE' as 'SAME' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(decideErpBankLine(await clerk(), line.id, { decision: 'DISTINCT' }))).toBe('ERP_BANK_LINE_NOT_IN_REVIEW');
        expect(await reasonOf(separateErpBankLine(await owner(), line.id))).toBe('ERP_BANK_LINE_NOT_SAME');
        expect((await listErpBankReviewLines(await clerk(), b.bankAccountId)).items).toHaveLength(0);
    });

    test('a duplicate repeats a transaction like it, is marked once, and is not matched', async () => {
        const mark = async (id: string, of: string | null) => markErpBankDuplicate(await owner(), id, { duplicateOfMovementId: of });
        const first = await moved({ amount: '9,00', day: '2026-02-12' });
        const same = await moved({ amount: '9,00', day: '2026-02-13' });
        const third = await moved({ amount: '9,00', day: '2026-02-13' });
        const unlike = await moved({ amount: '9,50', day: '2026-02-13' });
        expect(await reasonOf(mark(same, TOO_LONG))).toBe('status-404');
        expect(await reasonOf(mark(same, unlike))).toBe('ERP_BANK_DUPLICATE_REFUSED');
        expect(await mark(same, null)).toMatchObject({ replayed: true });
        expect(await mark(same, first)).toMatchObject({ replayed: false });
        expect(await mark(same, first)).toMatchObject({ replayed: true });
        expect(await reasonOf(mark(same, third))).toBe('ERP_BANK_MOVEMENT_DUPLICATE');
        expect(await refusedMatch(onAccount(same, '9.00'))).toBe('ERP_BANK_MOVEMENT_DUPLICATE');
        await mark(same, null);
        await propose(onAccount(third, '9.00'));
        expect(await reasonOf(mark(third, first))).toBe('ERP_BANK_MOVEMENT_MATCHED');
    });
});

describe('a match', () => {
    test('names 1 to 100 transactions and at most 100 things, each once', async () => {
        const many = <T>(one: (i: number) => T) => Array.from({ length: ERP_MATCH_PARTS_MAX + 1 }, (_, i) => one(i));
        const target = { kind: 'FEE' as const, accountCode: CODES.fee, amount: '1.00' };
        const cases: Array<Partial<ErpBankMatchInput>> = [
            { movements: [] },
            { movements: undefined },
            { movements: many((i) => ({ movementId: `m${i}` })) },
            { movements: [{ movementId: 'm' }], targets: undefined },
            { movements: [{ movementId: 'm' }], targets: many(() => target) },
            { movements: [{ movementId: 'm' }, { movementId: 'm' }] },
            { movements: [{ movementId: 'm' }], targets: [{ kind: 'OPEN_ITEM', openItemId: 'i', amount: '1' }, { kind: 'OPEN_ITEM', openItemId: 'i', amount: '1' }] },
            { movements: [{ movementId: 'm' }], entryDay: '2026-13-01' },
        ];
        for (const input of cases) expect(await refusedMatch(input)).toBe('ERP_FIELD_INVALID');
        for (const id of [NOWHERE, TOO_LONG]) expect(await refusedMatch(onAccount(id, '1.00'))).toBe('status-404');
    });

    test('takes from a transaction only what it holds, in the currency it is in', async () => {
        const id = await moved({ amount: '20,00' });
        const take = (amount: string, rate?: string) => ({ movements: [{ movementId: id, amount, ...(rate ? { rate } : {}) }], targets: onAccount(id, '20.00').targets });
        expect(await refusedMatch(take('0'))).toBe('ERP_AMOUNT_PRECISION');
        expect(await refusedMatch(take('1.234'))).toBe('ERP_AMOUNT_PRECISION');
        expect(await refusedMatch(take('-20.00'))).toBe('ERP_BANK_MOVEMENT_EXCEEDED');
        expect(await refusedMatch(take('20.01'))).toBe('ERP_BANK_MOVEMENT_EXCEEDED');
        expect(await refusedMatch(take('20.00', '1.1'))).toBe('ERP_FIELD_INVALID');
        const dollars = await moved({ amount: '0,01' }, { bankAccountId: b.usdAccountId, profileId: b.profileId });
        const usd = (rate?: string) => ({ movements: [{ movementId: dollars, ...(rate ? { rate } : {}) }], targets: onAccount(dollars, '0.01').targets });
        for (const rate of [undefined, '1', 'about one', '-0.9']) expect(await refusedMatch(usd(rate))).toBe('ERP_BANK_RATE_REQUIRED');
        // A cent at that rate is nothing at all in euro.
        expect(await refusedMatch(usd('0.1'))).toBe('ERP_AMOUNT_PRECISION');
    });

    test('says exactly what the money paid', async () => {
        const id = await moved({ amount: '30,00' });
        const { item } = await postedInvoice(prisma, await clerk(), b, 1000);
        await createErpAccount(await clerk(), b.bookId, { code: '498', label: 'Restricted', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01', restricted: true });
        const to = (...targets: ErpBankMatchInput['targets']) => refusedMatch({ movements: [{ movementId: id }], targets });
        const party = { kind: 'ON_ACCOUNT' as const, accountCode: CODES.receivable, amount: '30.00' };
        expect(await to({ ...party, customerId: b.customerId, amount: undefined })).toBe('ERP_AMOUNT_PRECISION');
        expect(await to({ ...party, customerId: b.customerId, amount: '0' })).toBe('ERP_AMOUNT_PRECISION');
        expect(await to(party)).toBe('ERP_PARTY_MISMATCH');
        expect(await to({ ...party, customerId: b.customerId, supplierId: b.supplierId })).toBe('ERP_PARTY_MISMATCH');
        expect(await to({ ...party, supplierId: NOWHERE })).toBe('ERP_PARTY_MISMATCH');
        expect(await to({ ...party, customerId: b.customerId, accountCode: undefined })).toBe('ERP_FIELD_INVALID');
        expect(await to({ ...party, customerId: b.customerId, accountCode: '999' })).toBe('ERP_ACCOUNT_UNKNOWN');
        expect(await to({ ...party, supplierId: b.supplierId })).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await to({ kind: 'FEE', accountCode: '498', amount: '30.00' })).toBe('ERP_BANK_ACCOUNT_RESTRICTED');
        expect(await to({ kind: 'FX_DIFFERENCE', accountCode: CODES.fxGain, amount: '30.00' })).toBe('ERP_BANK_FX_NOT_FOREIGN');
        expect(await to({ kind: 'OPEN_ITEM', amount: '30.00' })).toBe('status-404');
        expect(await to({ kind: 'OPEN_ITEM', openItemId: item.id, amount: '30.00' })).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await to({ kind: 'OPEN_ITEM', openItemId: item.id, amount: '-12.00' })).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await to({ kind: 'OPEN_ITEM', openItemId: item.id, amount: '12.00' })).toBe('ERP_BANK_MATCH_UNBALANCED');
        expect(await to()).toBe('ERP_BANK_MATCH_UNBALANCED');
        expect(await refusedMatch({ ...onAccount(id, '30.00'), entryDay: '2026-02-01' })).toBe('ERP_BANK_ENTRY_DAY');
        expect(await prisma.erpBankMatchMovement.count({ where: { movementId: id } })).toBe(0);
    });

    test('a command answers once, for one match', async () => {
        const id = await moved({ amount: '4,00' });
        const input = { commandId: cmd(), ...onAccount(id, '4.00'), note: '  ', fiscalReceiptRef: '<i></i>' };
        const made = await proposeErpBankMatch(await clerk(), b.bookId, input);
        expect(made).toMatchObject({ replayed: false, match: { note: null, reasons: ['CHOSEN_BY_HAND'] } });
        expect(await proposeErpBankMatch(await clerk(), b.bookId, input)).toMatchObject({ replayed: true, match: { id: made.match.id } });
        expect(await reasonOf(proposeErpBankMatch(await clerk(), b.bookId, { ...input, note: 'Other' }))).toBe('ERP_BANK_MATCH_COMMAND_REUSED');
        for (const bad of [NOWHERE, TOO_LONG]) expect(await reasonOf(getErpBankMatch(await clerk(), bad))).toBe('status-404');
    });

    test('is turned down once, with a reason from the list', async () => {
        const k = await propose(onAccount(await moved({ amount: '3,00' }), '3.00'));
        const reject = async (rejectionCode: string, expectedVersion = 1) => rejectErpBankMatch(await owner(), k.id, { expectedVersion, rejectionCode });
        expect(await reasonOf(reject('NO'))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(reject('WRONG_ITEM', 5))).toBe('ERP_STALE_VERSION');
        expect(await reject('WRONG_ITEM')).toMatchObject({ replayed: false, match: { status: 'REJECTED' } });
        expect(await reject('WRONG_ITEM')).toMatchObject({ replayed: true });
        expect(await reasonOf(reject('OTHER'))).toBe('ERP_BANK_MATCH_DECIDED');
        expect(await reasonOf(approveErpBankMatch(await owner(), k.id, { expectedVersion: 2 }))).toBe('ERP_BANK_MATCH_DECIDED');
    });

    test('is listed by status and account, a page at a time', async () => {
        const all = await listErpBankMatches(await clerk(), b.bookId, { cursor: TOO_LONG });
        expect(all.items.length).toBeGreaterThan(1);
        const first = await listErpBankMatches(await clerk(), b.bookId, { limit: 1 });
        const second = await listErpBankMatches(await clerk(), b.bookId, { limit: 1, cursor: first.nextCursor as string });
        expect([...first.items, ...second.items].map((k) => k.id)).toEqual(all.items.slice(0, 2).map((k) => k.id));
        expect((await listErpBankMatches(await clerk(), b.bookId, { status: 'REJECTED' })).items.map((k) => k.status)).toEqual(['REJECTED']);
        const dollars = await listErpBankMovements(await clerk(), b.bookId, { bankAccountId: b.usdAccountId, state: 'ALL' });
        expect(dollars.items.map((m) => m.currency)).toEqual(['USD']);
        const page = await listErpBankMovements(await clerk(), b.bookId, { limit: 1 });
        const next = await listErpBankMovements(await clerk(), b.bookId, { limit: 1, cursor: page.nextCursor as string });
        expect(next.items[0].id).not.toBe(page.items[0].id);
        expect((await listErpBankMovements(await clerk(), other.bookId, { cursor: page.nextCursor as string })).items.every((m) => m.id !== next.items[0].id)).toBe(true);
    });
});

describe('approving and undoing', () => {
    test('go from the version on screen, one step at a time, and answer a repeat', async () => {
        // Money sent to a supplier ahead of their invoice: what they owe back is theirs, not the customer's.
        const k = await propose({ movements: [{ movementId: await moved({ amount: '-60,00' }) }], targets: [{ kind: 'ON_ACCOUNT', supplierId: b.supplierId, accountCode: CODES.payable, amount: '-60.00' }] });
        const ask = async (over: Partial<Parameters<typeof requestErpBankUnmatch>[2]> = {}) =>
            requestErpBankUnmatch(await clerk(), k.id, { expectedVersion: 2, unmatchCode: 'WRONG_ACCOUNT', unmatchDay: '2026-02-20', ...over });
        const decide = async (decision: string, expectedVersion: number) => decideErpBankUnmatch(await owner(), k.id, { expectedVersion, decision: decision as 'APPROVE' });
        expect(await reasonOf(approveErpBankMatch(await owner(), k.id, { expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(ask({ expectedVersion: 1 }))).toBe('ERP_BANK_UNMATCH_STATE');
        expect(await approveErpBankMatch(await owner(), k.id, { expectedVersion: 1 })).toMatchObject({ match: { status: 'APPROVED', version: 2 } });
        const owedBack = (await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'SUPPLIER', asOfDay: '2026-03-31' })).items;
        expect(owedBack).toHaveLength(1);

        expect(await reasonOf(ask({ unmatchCode: 'NO' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(ask({ unmatchDay: 'today' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(ask({ unmatchDay: '2026-02-01' }))).toBe('ERP_BANK_ENTRY_DAY');
        expect(await reasonOf(ask({ expectedVersion: 9 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(decide('APPROVE', 2))).toBe('ERP_BANK_UNMATCH_STATE');
        expect(await ask()).toMatchObject({ replayed: false, match: { status: 'UNMATCH_REQUESTED', version: 3 } });
        expect(await ask()).toMatchObject({ replayed: true });
        expect(await reasonOf(decide('LATER', 3))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(decide('APPROVE', 9))).toBe('ERP_STALE_VERSION');
        // Turned down: the match stands, and it can be asked again.
        expect(await decide('DECLINE', 3)).toMatchObject({ match: { status: 'APPROVED', version: 4 } });
        expect(await reasonOf(decide('DECLINE', 3))).toBe('ERP_BANK_UNMATCH_STATE');
        await ask({ expectedVersion: 4 });
        expect(await decide('APPROVE', 5)).toMatchObject({ replayed: false, match: { status: 'UNMATCHED' } });
        expect(await decide('APPROVE', 5)).toMatchObject({ replayed: true });
        expect((await listErpOpenItems(await clerk(), b.bookId, { counterparty: 'SUPPLIER', asOfDay: '2026-03-31' })).items).toHaveLength(0);
    });

    test('a return names one approved payment, and waits no longer once that payment is undone', async () => {
        const paid = await propose(onAccount(await moved({ amount: '80,00' }), '80.00'));
        const back = await moved({ amount: '-80,00', day: '2026-02-12' });
        const target = { kind: 'RETURN' as const, returnsMatchId: paid.id };
        expect(await refusedMatch({ movements: [{ movementId: back }], targets: [target] })).toBe('ERP_BANK_RETURN_STATE');
        await approveErpBankMatch(await owner(), paid.id, { expectedVersion: 1 });
        expect(await refusedMatch({ movements: [{ movementId: back }], targets: [target, target] })).toBe('ERP_BANK_RETURN_NOT_WHOLE');
        for (const returnsMatchId of [undefined, NOWHERE, TOO_LONG]) expect(await refusedMatch({ movements: [{ movementId: back }], targets: [{ kind: 'RETURN', returnsMatchId }] })).toBe('status-404');
        const ret = await propose({ movements: [{ movementId: back }], targets: [target] });
        await requestErpBankUnmatch(await clerk(), paid.id, { expectedVersion: 2, unmatchCode: 'OTHER', unmatchDay: '2026-02-20' });
        expect(await reasonOf(approveErpBankMatch(await owner(), ret.id, { expectedVersion: 1 }))).toBe('ERP_BANK_RETURN_STATE');
        expect(await getErpBankMatch(await owner(), ret.id)).toMatchObject({ status: 'PROPOSED', journalId: null });
    });
});

describe('what an agent may put to the queue', () => {
    test('is one transaction against open items, for exactly what is left of it', async () => {
        const id = await moved({ amount: '12,00' });
        const { item } = await postedInvoice(prisma, await clerk(), b, 1000);
        const read = async (over: Partial<Parameters<typeof readErpBankMatchProposalTarget>[1]> = {}) =>
            readErpBankMatchProposalTarget(await clerk(), { bookId: b.bookId, movementId: id, openItems: [{ openItemId: item.id, amount: '12.00' }], ...over });
        const items = (...amounts: string[]) => ({ openItems: amounts.map((amount) => ({ openItemId: item.id, amount })) });
        expect(await read()).toMatchObject({ total: '12.00', currency: 'EUR', openItems: [{ openItemId: item.id, amount: '12.00' }] });
        expect(await reasonOf(read(items('6.00', '6.00')))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(read({ bookId: NOWHERE }))).toBe('status-404');
        expect(await reasonOf(read({ bookId: other.bookId }))).toBe('status-404');
        expect(await reasonOf(read({ movementId: NOWHERE }))).toBe('status-404');
        expect(await reasonOf(read({ openItems: [{ openItemId: NOWHERE, amount: '12.00' }] }))).toBe('status-404');
        expect(await reasonOf(read(items('0')))).toBe('ERP_AMOUNT_PRECISION');
        expect(await reasonOf(read(items('12.345')))).toBe('ERP_AMOUNT_PRECISION');
        expect(await reasonOf(read(items('12.01')))).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await reasonOf(read(items('-12.00')))).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await reasonOf(read(items('11.00')))).toBe('ERP_BANK_MATCH_UNBALANCED');
        const dollars = await moved({ amount: '12,00' }, { bankAccountId: b.usdAccountId, profileId: b.profileId });
        expect(await reasonOf(read({ movementId: dollars }))).toBe('ERP_BANK_RATE_REQUIRED');
        const k = await propose({ movements: [{ movementId: id }], targets: [{ kind: 'OPEN_ITEM', openItemId: item.id, amount: '12.00' }] });
        await approveErpBankMatch(await owner(), k.id, { expectedVersion: 1 });
        expect(['status-404', 'ERP_ALLOCATION_EXCEEDS', 'ERP_BANK_MOVEMENT_EXCEEDED']).toContain(await reasonOf(read()));
    });
});

/** Last: from here on the second book takes nothing more. */
describe('a book', () => {
    test('keeps a bounded number of bank accounts and mappings', async () => {
        const by = (await clerk()).userId as string;
        await prisma.erpBankStatementProfile.createMany({
            data: Array.from({ length: ERP_BANK_PROFILES_MAX }, (_, i) => ({
                tenantId: w.T1, bookId: other.bookId, profileLabel: `Mapping ${i}`, profileLabelKey: `mapping ${i}`, mappingJson: JSON.parse(JSON.stringify(MAPPING)), mappingHash: 'a'.repeat(64), createdByUserId: by,
            })),
        });
        expect(await reasonOf(createErpBankProfile(await clerk(), other.bookId, { label: 'One more', mapping: MAPPING }))).toBe('ERP_BANK_PROFILES_FULL');
        for (let i = 0; await prisma.erpBankAccount.count({ where: { bookId: other.bookId, accountStatus: 'ACTIVE' } }) < ERP_BANK_ACCOUNTS_MAX; i++) {
            const code = `503${100 + i}`;
            await createErpAccount(await clerk(), other.bookId, { code, label: `Bank ${i}`, nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01', controlKind: 'BANK' });
            await createErpBankAccount(await clerk(), other.bookId, { label: `Bank ${i}`, identifierKind: 'LOCAL', identifier: `LOC-${1000 + i}`, currency: 'EUR', ledgerAccountCode: code });
        }
        expect(await reasonOf(createErpBankAccount(await clerk(), other.bookId, { label: 'One more', identifierKind: 'LOCAL', identifier: 'LOC-9999', currency: 'EUR', ledgerAccountCode: CODES.bank }))).toBe('ERP_BANK_ACCOUNTS_FULL');
    });

    test('that is archived takes no bank account, no match and no agent\'s proposal', async () => {
        await updateErpBankAccount(await clerk(), other.usdAccountId, { expectedVersion: 3, close: true });
        const movementId = (await prisma.erpBankMovement.findFirstOrThrow({ where: { bookId: other.bookId } })).id;
        await prisma.erpBook.update({ where: { id: other.bookId }, data: { status: 'ARCHIVED' } });
        const refused: Array<() => Promise<unknown>> = [
            async () => createErpBankAccount(await clerk(), other.bookId, { label: 'New', identifierKind: 'LOCAL', identifier: 'NEW-1', currency: 'EUR', ledgerAccountCode: CODES.bank }),
            async () => updateErpBankAccount(await clerk(), other.usdAccountId, { expectedVersion: 4, reopen: true }),
            async () => propose(onAccount(movementId, '5.00'), other.bookId),
            async () => readErpBankMatchProposalTarget(await clerk(), { bookId: other.bookId, movementId, openItems: [{ openItemId: NOWHERE, amount: '5.00' }] }),
        ];
        for (const act of refused) expect(await reasonOf(act())).toBe('ERP_BOOK_ARCHIVED');
    });
});

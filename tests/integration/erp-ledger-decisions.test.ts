/**
 * THE LEDGER'S DECISIONS AT THEIR EDGES (Inflect Business P14, P15), against
 * the real database with row-level security live.
 *
 * What the suite carries: a book, a period, a policy, an account, a dimension
 * value, a journal line and an import line are each refused by name and leave
 * nothing behind; an archived book takes no new work; a command answered once
 * replays and never writes twice; a source document's later revision wins;
 * the database's own refusal reaches the caller as its reason; the posting
 * brake stops new postings and nothing else; an import matches what is here
 * and never overwrites it. The happy paths are the P14 and P15 suites'.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import type { RequestContext } from '@/app-layer/types';
import {
    closeErpFiscalPeriod,
    createErpBook,
    decideErpAccountingPolicy,
    draftErpAccountingPolicy,
    getErpBook,
    openErpFiscalPeriod,
    readPolicyInForceInTx,
    type ErpBookInput,
    type ErpPolicyInput,
} from '@/app-layer/usecases/erp/books';
import {
    createErpAccount,
    createErpDimensionValue,
    getErpAccount,
    listErpAccounts,
    listErpDimensionValues,
    updateErpAccount,
    updateErpDimensionValue,
    type ErpAccountInput,
} from '@/app-layer/usecases/erp/ledger-accounts';
import {
    addErpTaxRegistration,
    createErpCustomer,
    createErpItem,
    createErpSupplier,
    createErpUnit,
} from '@/app-layer/usecases/erp/master-records';
import { importErpMasterRecords, type ErpImportInput } from '@/app-layer/usecases/erp/imports';
import {
    discardErpJournal,
    draftErpJournal,
    getErpJournal,
    importErpOpening,
    journalTriggerReason,
    listErpJournals,
    postErpJournal,
    postErpSourceEvent,
    reverseErpJournal,
    type ErpJournalDraftInput,
    type ErpJournalLineInput,
    type ErpSourcePostingInput,
} from '@/app-layer/usecases/erp/journals';

// The brake is a leaf module, so the pause is rehearsed without editing it.
const brakes = { posting: true };
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return brakes.posting;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpld');

let clerk: RequestContext;
let owner: RequestContext;
let controller: RequestContext;
let reader: RequestContext;

beforeAll(async () => {
    await w.setUp();
    clerk = await w.ctxOf(w.T1, 'clerk');
    owner = await w.ctxOf(w.T1, 'owner');
    controller = await w.ctxOf(w.T1, 'controller');
    reader = await w.ctxOf(w.T1, 'reader');
});
afterEach(() => {
    brakes.posting = true;
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpDimensionValue.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
        (q) => prisma.erpImportBatch.deleteMany(q),
        (q) => prisma.erpTaxRegistration.deleteMany(q),
        (q) => prisma.erpItem.deleteMany(q),
        (q) => prisma.erpUnit.deleteMany(q),
        (q) => prisma.erpSupplier.deleteMany(q),
        (q) => prisma.erpCustomer.deleteMany(q),
        (q) => prisma.vendor.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

// ─── Helpers ──────────────────────────────────────────────────────────────

interface Refusal {
    status?: number;
    message?: string;
    reason?: string;
    field?: string;
    details?: Record<string, unknown>;
}

/** What a refused promise carries; a promise that resolved is a failure of its own. */
async function refusal(p: Promise<unknown>): Promise<Refusal> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; message?: string; details?: Record<string, unknown> };
        return {
            status: e.status, message: e.message, details: e.details,
            reason: e.details?.reason as string | undefined, field: e.details?.field as string | undefined,
        };
    }
    return { reason: 'resolved' };
}
const fieldInvalid = (field: string) => expect.objectContaining({ status: 400, reason: 'ERP_FIELD_INVALID', field });
const refusedAs = (status: number, reason: string) => expect.objectContaining({ status, reason });
/** A value of a type the API's schema would have refused, for the usecase's own check. */
const wrong = <T>(value: unknown): T => value as T;

const cmd = () => `cmd-${randomUUID()}`;
const evt = () => `evt-${randomUUID()}`;
let bookSeq = 0;
const nextBook = () => {
    bookSeq += 1;
    return { code: `LD${bookSeq}`, entityLabel: `Decision Book ${bookSeq} AD`, taxpayerId: String(300000000 + bookSeq) };
};

const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string, extra: Partial<ErpJournalLineInput> = {}): ErpJournalLineInput =>
    ({ accountCode, side, amount, ...extra });
const cashSale = (amount: string) => [line('501', 'DEBIT', amount), line('702', 'CREDIT', amount)];

async function auditOf(entityId: string, action: string) {
    const rows = await prisma.auditLog.findMany({
        where: { tenantId: w.T1, entityId, action }, orderBy: { createdAt: 'asc' }, select: { userId: true, detailsJson: true },
    });
    return rows.map((r) => ({ userId: r.userId, details: r.detailsJson as Record<string, unknown> }));
}

/** A book open from December 2025 (kept in lev) to January 2026 (in euro), with a chart. */
async function chart() {
    const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2025-12' });
    await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-01' });
    const acct = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Partial<ErpAccountInput> = {}) =>
        createErpAccount(clerk, book.id, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2025-12-01', ...extra });
    const cash = await acct('501', 'DEBIT');
    await acct('502', 'DEBIT', { currency: 'usd' });
    await acct('505', 'DEBIT', { effectiveTo: '2026-01-15' });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await acct('4532', 'CREDIT', { controlKind: 'VAT' });
    const sales = await acct('702', 'CREDIT');
    await acct('101', 'CREDIT', { restricted: true });
    await acct('602', 'DEBIT', { requiredDimensions: ['DEPARTMENT', 'COST_CENTER'] });
    await acct('70', 'CREDIT', { kind: 'PARENT' });
    await createErpDimensionValue(clerk, book.id, { dimension: 'COST_CENTER', code: 'HQ', label: 'Head office' });
    await createErpDimensionValue(clerk, book.id, { dimension: 'DEPARTMENT', code: 'OPS', label: 'Operations' });
    return { bookId: book.id, cashId: cash.id, salesId: sales.id };
}

const archive = (bookId: string) => prisma.erpBook.update({ where: { id: bookId }, data: { status: 'ARCHIVED' } });

// ─── Books, periods and policies ──────────────────────────────────────────

const SERIES = [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }];

describe('ERP books, periods and policies at their edges', () => {
    it('refuses a book whose code, name, taxpayer, VAT number, zone or first period does not read, and opens none', async () => {
        const good: ErpBookInput = { code: 'NOPE', entityLabel: 'Refused Book AD', taxpayerId: '123456789', openingPeriod: '2026-01' };
        const cases: Array<[string, Partial<Record<keyof ErpBookInput, unknown>>]> = [
            ['code', { code: 'A' }],
            ['code', { code: 'НОВА' }],
            ['code', { code: 7 }],
            ['entityLabel', { entityLabel: '   ' }],
            ['entityLabel', { entityLabel: 'x'.repeat(201) }],
            ['entityLabel', { entityLabel: undefined }],
            ['taxpayerId', { taxpayerId: '12345678' }],
            ['taxpayerId', { taxpayerId: 123456789 }],
            ['vatNumber', { vatNumber: 'DE123456789' }],
            ['timeZone', { timeZone: 'Mars/Olympus' }],
            ['openingPeriod', { openingPeriod: '2026-13' }],
        ];
        for (const [field, change] of cases) {
            expect(await refusal(createErpBook(clerk, wrong<ErpBookInput>({ ...good, ...change })))).toEqual(fieldInvalid(field));
        }
        expect(await prisma.erpBook.count({ where: { tenantId: w.T1, code: 'NOPE' } })).toBe(0);
    });

    it('opens a branch\'s book in its own zone, and its policies read dates there unless they name another', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), taxpayerId: '123 456 789 0123', timeZone: 'Europe/London', openingPeriod: '2026-01' });
        expect(book).toEqual(expect.objectContaining({ taxpayerId: '1234567890123', vatNumber: null, timeZone: 'Europe/London' }));
        const inherited = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        const named = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES, timeZone: 'Europe/Sofia' });
        expect([inherited.timeZone, named.timeZone]).toEqual(['Europe/London', 'Europe/Sofia']);
        expect([inherited.revision, named.revision]).toEqual([1, 2]);
        // Nothing approved yet, so no policy applies on any day.
        expect(await runInTenantContext(clerk, (db) => readPolicyInForceInTx(db, w.T1, book.id, '2026-06-01'))).toBeNull();
        // The drafter reads that they may not decide it; the approver that they may.
        expect((await getErpBook(clerk, book.id)).policies.map((p) => p.canDecide)).toEqual([false, false]);
        expect((await getErpBook(owner, book.id)).policies.map((p) => p.canDecide)).toEqual([true, true]);
        expect((await auditOf(named.id, 'ERP_POLICY_DRAFTED'))[0].details).toEqual(expect.objectContaining({ revision: 2, contentHash: named.contentHash }));
    });

    it('refuses a policy draft that does not read, and drafts none', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const good: ErpPolicyInput = { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES };
        const series = (change: Record<string, unknown>) => ({ documentSeries: [{ ...SERIES[0], ...change }] });
        const cases: Array<[string, Record<string, unknown>]> = [
            ['effectiveFrom', { effectiveFrom: '2026-02-30' }],
            ['vatStatus', { vatStatus: 'MAYBE' }],
            ['timeZone', { timeZone: 'Nowhere/Land' }],
            ['documentSeries', { documentSeries: 'INVOICE' }],
            ['documentSeries', { documentSeries: [] }],
            ['documentSeries', { documentSeries: Array.from({ length: 21 }, (_, i) => ({ documentKind: `KIND_${'ABCDEFGHIJKLMNOPQRSTU'[i]}`, prefix: '', nextNumber: 1 })) }],
            ['documentSeries', series({ documentKind: 'invoice' })],
            ['documentSeries', series({ documentKind: 5 })],
            ['documentSeries', series({ prefix: 'too-long-a-prefix' })],
            ['documentSeries', series({ prefix: null })],
            ['documentSeries', series({ nextNumber: 0 })],
            ['documentSeries', series({ nextNumber: 1.5 })],
            ['documentSeries', series({ nextNumber: 10_000_000_000 })],
            ['documentSeries', { documentSeries: [SERIES[0], { ...SERIES[0], prefix: 'B' }] }],
        ];
        for (const [field, change] of cases) {
            expect(await refusal(draftErpAccountingPolicy(clerk, book.id, wrong<ErpPolicyInput>({ ...good, ...change })))).toEqual(fieldInvalid(field));
        }
        expect(await prisma.erpAccountingPolicy.count({ where: { bookId: book.id } })).toBe(0);
    });

    it('takes a decision only on a revision that exists, in words it knows, and records who rejected it and why', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const draft = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        const contentHash = draft.contentHash;
        expect(await refusal(decideErpAccountingPolicy(owner, draft.id, { decision: wrong('MAYBE'), contentHash }))).toEqual(fieldInvalid('decision'));
        expect(await refusal(decideErpAccountingPolicy(owner, draft.id, { decision: 'REJECT', contentHash }))).toEqual(fieldInvalid('rejectionCode'));
        expect(await refusal(decideErpAccountingPolicy(owner, draft.id, { decision: 'REJECT', contentHash, rejectionCode: wrong('BECAUSE') }))).toEqual(fieldInvalid('rejectionCode'));
        for (const id of ['', 'x'.repeat(65), 'no-such-policy']) {
            expect((await refusal(decideErpAccountingPolicy(owner, id, { decision: 'APPROVE', contentHash }))).status).toBe(404);
        }
        expect((await getErpBook(owner, book.id)).policies[0].status).toBe('DRAFT');

        const rejected = await decideErpAccountingPolicy(owner, draft.id, { decision: 'REJECT', contentHash, rejectionCode: 'WRONG_SERIES' });
        expect(rejected).toEqual(expect.objectContaining({ status: 'REJECTED', rejectionCode: 'WRONG_SERIES', canDecide: false, replayed: false }));
        expect(await auditOf(draft.id, 'ERP_POLICY_REJECTED')).toEqual([
            { userId: w.user.owner, details: expect.objectContaining({ rejectionCode: 'WRONG_SERIES', contentHash }) },
        ]);
        // The same words from another approver are not a replay of the first one's decision.
        const second = await refusal(decideErpAccountingPolicy(controller, draft.id, { decision: 'REJECT', contentHash, rejectionCode: 'WRONG_SERIES' }));
        expect(second).toEqual(refusedAs(409, 'ERP_POLICY_DECIDED'));
        expect(second.details?.latest).toEqual(expect.objectContaining({ decidedByUserId: w.user.owner }));
    });

    it('closes a period once, and refuses one that does not read or does not exist', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        expect(await refusal(openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-2' }))).toEqual(fieldInvalid('periodCode'));
        for (const id of ['', 'x'.repeat(65), 'no-such-period']) {
            expect((await refusal(closeErpFiscalPeriod(owner, id, { expectedVersion: 1 }))).status).toBe(404);
        }
        for (const id of ['', 'x'.repeat(65), 'no-such-book']) expect((await refusal(getErpBook(clerk, id))).status).toBe(404);
        const january = book.periods[0];
        await closeErpFiscalPeriod(owner, january.id, { expectedVersion: 1 });
        // Closed already, and not by the version this caller read.
        expect(await refusal(closeErpFiscalPeriod(owner, january.id, { expectedVersion: 2 }))).toEqual(refusedAs(409, 'ERP_PERIOD_CLOSED'));
        expect(await auditOf(january.id, 'ERP_PERIOD_CLOSED')).toHaveLength(1);
    });

    it('takes no new period, policy, account, value, journal, opening or document in an archived book, and still reads it', async () => {
        const { bookId, cashId } = await chart();
        const value = await prisma.erpDimensionValue.findFirstOrThrow({ where: { bookId, code: 'HQ' }, orderBy: { id: 'asc' } });
        await archive(bookId);
        const writes: Array<Promise<unknown>> = [
            openErpFiscalPeriod(clerk, bookId, { periodCode: '2026-02' }),
            draftErpAccountingPolicy(clerk, bookId, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES }),
            createErpAccount(clerk, bookId, { code: '999', label: 'Late', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' }),
            updateErpAccount(clerk, cashId, { expectedVersion: 1, label: 'Late' }),
            createErpDimensionValue(clerk, bookId, { dimension: 'PROJECT', code: 'LATE', label: 'Late' }),
            updateErpDimensionValue(clerk, value.id, { expectedVersion: 1, label: 'Late' }),
            draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-05', lines: cashSale('1.00') }),
            importErpOpening(clerk, bookId, { entryDate: '2026-01-01', lines: cashSale('1.00') }),
        ];
        for (const write of writes) expect(await refusal(write)).toEqual(refusedAs(409, 'ERP_BOOK_ARCHIVED'));
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(0);
        expect((await getErpBook(reader, bookId)).periods.map((p) => p.periodCode)).toEqual(['2025-12', '2026-01']);
        expect((await listErpAccounts(reader, bookId)).items.map((a) => a.code)).not.toContain('999');
    });
});

// ─── The chart ────────────────────────────────────────────────────────────

describe('ERP accounts and dimension values at their edges', () => {
    it('refuses an account whose definition does not read, naming the field, and writes none', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const good: ErpAccountInput = { code: '601', label: 'Materials', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' };
        const cases: Array<[string, Record<string, unknown>]> = [
            ['label', { label: '' }],
            ['label', { label: 12 }],
            ['label', { label: 'x'.repeat(201) }],
            ['nature', { nature: 'BOTH' }],
            ['kind', { kind: 'GROUP' }],
            ['controlKind', { controlKind: 'CASH' }],
            ['currency', { currency: 'EURO' }],
            ['parentCode', { parentCode: 'none' }],
            ['effectiveFrom', { effectiveFrom: '01.01.2026' }],
            ['effectiveTo', { effectiveTo: 'never' }],
            ['effectiveTo', { effectiveTo: '2025-12-31' }],
            ['statementLine', { statementLine: 7 }],
            ['requiredDimensions', { requiredDimensions: 'PROJECT' }],
            ['requiredDimensions', { requiredDimensions: ['PROJECT', 'REGION'] }],
            // A parent only groups: none of the four things a line needs.
            ['kind', { kind: 'PARENT', currency: 'EUR' }],
            ['kind', { kind: 'PARENT', restricted: true }],
            ['kind', { kind: 'PARENT', requiredDimensions: ['PROJECT'] }],
        ];
        for (const [field, change] of cases) {
            expect(await refusal(createErpAccount(clerk, book.id, wrong<ErpAccountInput>({ ...good, ...change })))).toEqual(fieldInvalid(field));
        }
        for (const id of ['', 'x'.repeat(65), 'no-such-book']) expect((await refusal(createErpAccount(clerk, id, good))).status).toBe(404);
        // A parent code no account of the book has.
        expect(await refusal(createErpAccount(clerk, book.id, { ...good, parentCode: '60' }))).toEqual(refusedAs(400, 'ERP_ACCOUNT_PARENT_INVALID'));
        expect(await prisma.erpAccount.count({ where: { bookId: book.id } })).toBe(0);
    });

    it('replays the whole definition, last day and currency included, and refuses one that differs only there', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const input: ErpAccountInput = {
            code: '502', label: 'Dollar account', nature: 'DEBIT', kind: 'POSTING', currency: ' usd ', effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30',
        };
        const made = await createErpAccount(clerk, book.id, input);
        expect(made).toEqual(expect.objectContaining({ currency: 'USD', effectiveTo: '2026-06-30', replayed: false }));
        expect(await createErpAccount(clerk, book.id, { ...input, currency: 'USD' })).toEqual(expect.objectContaining({ id: made.id, replayed: true }));
        for (const change of [{ effectiveTo: null }, { currency: null }, { effectiveTo: '2026-07-31' }]) {
            const refused = await refusal(createErpAccount(clerk, book.id, { ...input, ...change }));
            expect(refused).toEqual(refusedAs(409, 'ERP_ACCOUNT_CODE_TAKEN'));
            expect(refused.details?.accountId).toBe(made.id);
        }
        expect(await auditOf(made.id, 'ERP_ACCOUNT_CREATED')).toHaveLength(1);
    });

    it('changes what may change, names it in the audit row, and writes nothing when nothing changes', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const account = await createErpAccount(clerk, book.id, { code: '602', label: 'Services', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01', effectiveTo: '2026-03-31' });
        const same = await updateErpAccount(clerk, account.id, { expectedVersion: 1 });
        expect(same).toEqual(expect.objectContaining({ version: 1, replayed: true }));

        const changed = await updateErpAccount(clerk, account.id, {
            expectedVersion: 1, statementLine: 'pl.a.2', restricted: true, requiredDimensions: ['PROJECT'], effectiveTo: null,
        });
        expect(changed).toEqual(expect.objectContaining({
            version: 2, statementLine: 'PL.A.2', restricted: true, requiredDimensions: ['PROJECT'], effectiveTo: null, replayed: false,
        }));
        // An empty mapping takes it off again.
        expect((await updateErpAccount(clerk, account.id, { expectedVersion: 2, statementLine: '' })).statementLine).toBeNull();
        expect(await refusal(updateErpAccount(clerk, account.id, { expectedVersion: 3, effectiveTo: 'soon' }))).toEqual(fieldInvalid('effectiveTo'));
        expect((await auditOf(account.id, 'ERP_ACCOUNT_CHANGED')).map((r) => r.details.changed)).toEqual([
            ['statementLine', 'restricted', 'requiredDimensions', 'effectiveTo'],
            ['statementLine'],
        ]);

        const parent = await createErpAccount(clerk, book.id, { code: '60', label: 'Costs', nature: 'DEBIT', kind: 'PARENT', effectiveFrom: '2026-01-01' });
        expect(await refusal(updateErpAccount(clerk, parent.id, { expectedVersion: 1, restricted: true }))).toEqual(fieldInvalid('restricted'));
        expect(await refusal(updateErpAccount(clerk, parent.id, { expectedVersion: 1, requiredDimensions: ['PROJECT'] }))).toEqual(fieldInvalid('requiredDimensions'));
        // An empty list asks a parent for nothing, so it is taken.
        expect(await updateErpAccount(clerk, parent.id, { expectedVersion: 1, requiredDimensions: [] })).toEqual(expect.objectContaining({ version: 2, requiredDimensions: [] }));
    });

    it('reads one account and a filtered chart to whoever may read the book, and nothing to anybody else', async () => {
        const { bookId, cashId } = await chart();
        expect(await getErpAccount(reader, cashId)).toEqual(expect.objectContaining({ id: cashId, code: '501', effectiveFrom: '2025-12-01', effectiveTo: null }));
        expect((await listErpAccounts(reader, bookId, { kind: 'PARENT' })).items.map((a) => a.code)).toEqual(['70']);
        const other = await w.ctxOf(w.T2, 'owner2');
        expect((await refusal(getErpAccount(other, cashId))).status).toBe(404);
        expect((await refusal(updateErpAccount(other, cashId, { expectedVersion: 1, label: 'Taken over' }))).status).toBe(404);
        for (const id of ['', 'x'.repeat(65)]) {
            expect((await refusal(getErpAccount(reader, id))).status).toBe(404);
            expect((await refusal(updateErpAccount(clerk, id, { expectedVersion: 1, label: 'x' }))).status).toBe(404);
            expect((await refusal(listErpAccounts(reader, id))).status).toBe(404);
        }
        expect((await getErpAccount(reader, cashId)).label).toBe('Account 501');
    });

    it('keeps a dimension value\'s code, renames it by version and lists every dimension in order', async () => {
        const book = await createErpBook(clerk, { ...nextBook(), openingPeriod: '2026-01' });
        const add = (input: Record<string, unknown>) =>
            createErpDimensionValue(clerk, book.id, wrong<Parameters<typeof createErpDimensionValue>[2]>({ dimension: 'PROJECT', code: 'P-1', label: 'Project one', ...input }));
        expect(await refusal(add({ dimension: 'REGION' }))).toEqual(fieldInvalid('dimension'));
        expect(await refusal(add({ code: '-1' }))).toEqual(fieldInvalid('code'));
        expect(await refusal(add({ code: 1 }))).toEqual(fieldInvalid('code'));
        expect(await refusal(add({ label: 'x'.repeat(121) }))).toEqual(fieldInvalid('label'));
        const project = await add({});
        await add({ dimension: 'COST_CENTER', code: 'HQ', label: 'Head office' });

        const renamed = await updateErpDimensionValue(clerk, project.id, { expectedVersion: 1, label: 'Project first' });
        expect(renamed).toEqual(expect.objectContaining({ code: 'P-1', label: 'Project first', active: true, version: 2, replayed: false }));
        const stale = await refusal(updateErpDimensionValue(clerk, project.id, { expectedVersion: 1, active: false }));
        expect(stale).toEqual(refusedAs(409, 'ERP_STALE_VERSION'));
        expect(stale.details?.latest).toEqual(expect.objectContaining({ label: 'Project first', version: 2 }));
        expect(await updateErpDimensionValue(clerk, project.id, { expectedVersion: 2 })).toEqual(expect.objectContaining({ version: 2, replayed: true }));
        for (const id of ['', 'x'.repeat(65), 'no-such-value']) {
            expect((await refusal(updateErpDimensionValue(clerk, id, { expectedVersion: 1, active: false }))).status).toBe(404);
        }
        expect((await listErpDimensionValues(reader, book.id)).items.map((v) => [v.dimension, v.code])).toEqual([['COST_CENTER', 'HQ'], ['PROJECT', 'P-1']]);
        expect(await auditOf(project.id, 'ERP_DIMENSION_VALUE_CHANGED')).toHaveLength(1);
    });
});

// ─── Journals ─────────────────────────────────────────────────────────────

describe('ERP journals at their edges', () => {
    it('refuses a draft that does not read, naming the line and the field, and leaves the book empty', async () => {
        const { bookId } = await chart();
        const good = { entryDate: '2026-01-10', lines: cashSale('10.00') };
        const first = (extra: Record<string, unknown>) => ({ lines: [{ ...good.lines[0], ...extra }, good.lines[1]] });
        const cases: Array<[Record<string, unknown>, { status?: number; reason?: string; field?: string }]> = [
            [{ entryDate: '2026-01-32' }, { field: 'entryDate' }],
            [{ documentDate: 'yesterday' }, { field: 'documentDate' }],
            [{ memo: 7 }, { field: 'memo' }],
            [{ memo: 'x'.repeat(501) }, { field: 'memo' }],
            [{ lines: good.lines.slice(0, 1) }, { field: 'lines' }],
            [{ lines: 'none' }, { field: 'lines' }],
            [{ lines: Array.from({ length: 201 }, () => good.lines[0]) }, { field: 'lines' }],
            [{ lines: [null, good.lines[1]] }, { field: 'lines.0.accountCode' }],
            [first({ accountCode: 'cash' }), { field: 'lines.0.accountCode' }],
            [first({ side: 'LEFT' }), { field: 'lines.0.side' }],
            [first({ currency: 'EURO' }), { field: 'lines.0.currency' }],
            [first({ accountCode: '502' }), { field: 'lines.0.currency', reason: 'ERP_ACCOUNT_CURRENCY' }],
            [first({ rate: '2' }), { field: 'lines.0.rate' }],
            [first({ currency: 'JPY', rate: '0.0001', amount: '0.01' }), { field: 'lines.0.amount', reason: 'ERP_AMOUNT_PRECISION' }],
            [first({ currency: 'GBP', rate: '9', amount: '20000000.00' }), { field: 'lines.0.amount', reason: 'ERP_AMOUNT_PRECISION' }],
            [first({ memo: 'x'.repeat(301) }), { field: 'lines.0.memo' }],
            [first({ documentRef: 'x'.repeat(61) }), { field: 'lines.0.documentRef' }],
            [first({ costCenter: 5 }), { field: 'lines.0.costCenter', reason: 'ERP_DIMENSION_INVALID' }],
            // A cost centre's code is no department.
            [first({ department: 'HQ' }), { field: 'lines.0.department', reason: 'ERP_DIMENSION_INVALID' }],
            [first({ accountCode: '602', costCenter: 'HQ' }), { field: 'lines.0.department', reason: 'ERP_DIMENSION_REQUIRED' }],
            // Two lines that fit, a journal that does not.
            [{ lines: [...cashSale('15000000.00'), ...cashSale('15000000.00')] }, { field: 'lines', reason: 'ERP_AMOUNT_PRECISION' }],
            [{ correctsJournalId: 'x'.repeat(65) }, { field: 'correctsJournalId' }],
            // A parent account, and one whose last day has passed, take no line.
            [first({ accountCode: '70' }), { status: 409, reason: 'ERP_ACCOUNT_NOT_POSTABLE' }],
            [{ entryDate: '2026-01-16', ...first({ accountCode: '505' }) }, { status: 409, reason: 'ERP_ACCOUNT_NOT_POSTABLE' }],
        ];
        for (const [change, wanted] of cases) {
            const got = await refusal(draftErpJournal(clerk, bookId, wrong<ErpJournalDraftInput>({ commandId: cmd(), ...good, ...change })));
            expect(got).toEqual(expect.objectContaining({ status: 400, reason: 'ERP_FIELD_INVALID', ...wanted }));
        }
        expect(await refusal(draftErpJournal(clerk, bookId, { ...good, commandId: 'short' }))).toEqual(refusedAs(400, 'ERP_COMMAND_ID_REQUIRED'));
        for (const id of ['', 'no-such-book']) {
            expect((await refusal(draftErpJournal(clerk, id, { ...good, commandId: cmd() }))).status).toBe(404);
            expect((await refusal(listErpJournals(reader, id))).status).toBe(404);
            expect((await refusal(getErpJournal(reader, id))).status).toBe(404);
        }
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(0);
    });

    it('takes a line with every dimension, on the account\'s last day, and drops an empty memo', async () => {
        const { bookId } = await chart();
        const draft = await draftErpJournal(clerk, bookId, {
            commandId: cmd(), entryDate: '2026-01-15', documentDate: '2026-01-12', memo: '  ',
            lines: [line('602', 'DEBIT', '10.00', { costCenter: 'hq', department: 'OPS', memo: 'Courier' }), line('505', 'CREDIT', '10.00', { currency: 'EUR', rate: '1' })],
        });
        expect(draft).toEqual(expect.objectContaining({ memo: null, entryDate: '2026-01-15', documentDate: '2026-01-12' }));
        expect(draft.lines[0]).toEqual(expect.objectContaining({ costCenter: 'HQ', department: 'OPS', project: null, memo: 'Courier' }));
        expect(draft.lines[1]).toEqual(expect.objectContaining({ costCenter: null, department: null, credit: '10.00' }));

        // The same day in December is kept in lev, so a euro line there carries its rate.
        const lev = await draftErpJournal(clerk, bookId, {
            commandId: cmd(), entryDate: '2025-12-20', lines: [line('501', 'DEBIT', '100.00', { currency: 'EUR', rate: '1.95583' }), line('702', 'CREDIT', '195.58')],
        });
        expect(lev).toEqual(expect.objectContaining({ currency: 'BGN', total: '195.58', periodCode: '2025-12' }));
    });

    it('lets one version of a draft move once: a stale one is refused and a repeated discard replays', async () => {
        const { bookId } = await chart();
        const draft = await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-10', lines: cashSale('7.00') });
        for (const act of [postErpJournal, discardErpJournal]) {
            const stale = await refusal(act(clerk, draft.id, { expectedVersion: 5 }));
            expect(stale).toEqual(refusedAs(409, 'ERP_STALE_VERSION'));
            expect(stale.details?.latest).toEqual(expect.objectContaining({ id: draft.id, version: 1, status: 'DRAFT' }));
        }
        expect(await discardErpJournal(clerk, draft.id, { expectedVersion: 1 })).toEqual(expect.objectContaining({ status: 'DISCARDED', version: 2, replayed: false }));
        expect(await discardErpJournal(clerk, draft.id, { expectedVersion: 1 })).toEqual(expect.objectContaining({ status: 'DISCARDED', version: 2, replayed: true }));
        expect(await refusal(discardErpJournal(clerk, draft.id, { expectedVersion: 2 }))).toEqual(refusedAs(409, 'ERP_JOURNAL_NOT_DRAFT'));
        const post = await refusal(postErpJournal(clerk, draft.id, { expectedVersion: 1 }));
        expect(post).toEqual(refusedAs(409, 'ERP_JOURNAL_NOT_DRAFT'));
        expect(post.details?.status).toBe('DISCARDED');
        expect(await auditOf(draft.id, 'ERP_JOURNAL_DISCARDED')).toHaveLength(1);
        expect(await auditOf(draft.id, 'ERP_JOURNAL_POSTED')).toHaveLength(0);
    });

    it('records who tried to post their own restricted journal', async () => {
        const { bookId } = await chart();
        const draft = await draftErpJournal(owner, bookId, { commandId: cmd(), entryDate: '2026-01-10', lines: [line('501', 'DEBIT', '9.00'), line('101', 'CREDIT', '9.00')] });
        expect(await refusal(postErpJournal(owner, draft.id, { expectedVersion: 1 }))).toEqual(refusedAs(403, 'ERP_JOURNAL_SELF_APPROVAL'));
        expect(await auditOf(draft.id, 'AUTHZ_DENIED')).toEqual([
            { userId: w.user.owner, details: expect.objectContaining({ reason: 'ERP_JOURNAL_SELF_APPROVAL' }) },
        ]);
        expect((await getErpJournal(reader, draft.id)).status).toBe('DRAFT');
    });

    it('gives the database\'s own refusal as its reason when the book moved under a draft', async () => {
        const { bookId, cashId, salesId } = await chart();
        const draftOn = (entryDate: string) => draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate, lines: cashSale('4.00') });
        const january = await draftOn('2026-01-20');
        // The cash account is closed to later days after the draft was made.
        await updateErpAccount(clerk, cashId, { expectedVersion: 1, effectiveTo: '2026-01-19' });
        expect(await refusal(postErpJournal(clerk, january.id, { expectedVersion: 1 }))).toEqual(refusedAs(409, 'ERP_ACCOUNT_NOT_POSTABLE'));
        // Reopened, but the sales account now needs a second person: the plain draft may not touch it.
        await updateErpAccount(clerk, cashId, { expectedVersion: 2, effectiveTo: null });
        await updateErpAccount(clerk, salesId, { expectedVersion: 1, restricted: true });
        expect(await refusal(postErpJournal(clerk, january.id, { expectedVersion: 1 }))).toEqual(refusedAs(409, 'ERP_JOURNAL_RESTRICTION'));
        expect(await getErpJournal(clerk, january.id)).toEqual(expect.objectContaining({ status: 'DRAFT', number: null, version: 1 }));
        expect(await auditOf(january.id, 'ERP_JOURNAL_POSTED')).toHaveLength(0);

        // Lines that do not add up are the caller's fault (400), whoever wrote them.
        const period = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId, periodCode: '2026-01' }, orderBy: { id: 'asc' } });
        const day = new Date('2026-01-06T00:00:00Z');
        const raw = await prisma.erpJournal.create({
            data: {
                tenantId: w.T1, bookId, periodId: period.id, kind: 'MANUAL', entryDate: day, documentDate: day, currency: 'EUR',
                totalMinor: 100, lineCount: 2, commandKey: `raw-${randomUUID()}`, commandHash: 'b'.repeat(64),
            },
        });
        const row = { tenantId: w.T1, bookId, journalId: raw.id, lineCurrency: 'EUR', rate: '1' };
        await prisma.erpJournalLine.createMany({
            data: [
                { ...row, lineNo: 1, accountId: cashId, debitMinor: 100, amountMinor: 100 },
                { ...row, lineNo: 2, accountId: cashId, creditMinor: 99, amountMinor: 99 },
            ],
        });
        await prisma.erpSourceEvent.create({
            data: {
                tenantId: w.T1, bookId, journalId: raw.id, eventId: `raw:${raw.id}`, sourceSystem: 'MANUAL', documentType: 'JOURNAL',
                sourceId: raw.id, revision: 1, effectType: 'ENTRY', payloadHash: 'b'.repeat(64),
            },
        });
        expect(await refusal(postErpJournal(clerk, raw.id, { expectedVersion: 1 }))).toEqual(refusedAs(400, 'ERP_JOURNAL_UNBALANCED'));

        expect(journalTriggerReason('ERP_PERIOD_CLOSED: the period is closed')).toBe('ERP_PERIOD_CLOSED');
        expect(journalTriggerReason(new Error('connection reset'))).toBeNull();
    });

    it('drafts nothing in a closed period', async () => {
        const { bookId } = await chart();
        const december = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId, periodCode: '2025-12' }, orderBy: { id: 'asc' } });
        await closeErpFiscalPeriod(owner, december.id, { expectedVersion: 1 });
        const refused = await refusal(draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2025-12-31', lines: cashSale('1.00') }));
        expect(refused).toEqual(refusedAs(409, 'ERP_PERIOD_CLOSED'));
        expect(refused.details?.periodCode).toBe('2025-12');
    });

    it('answers a repeated reversal command once, and never reverses a draft or across the change of currency', async () => {
        const { bookId } = await chart();
        const posted = await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-10', lines: cashSale('30.00') });
        expect(await refusal(reverseErpJournal(clerk, posted.id, { commandId: cmd(), entryDate: '2026-01-11' }))).toEqual(refusedAs(409, 'ERP_JOURNAL_REVERSAL_INVALID'));
        await postErpJournal(clerk, posted.id, { expectedVersion: 1 });
        expect(await refusal(reverseErpJournal(clerk, posted.id, { commandId: cmd(), entryDate: '2026-1-11' }))).toEqual(fieldInvalid('entryDate'));

        const command = { commandId: cmd(), entryDate: '2026-01-11', memo: 'Entered twice' };
        const reversal = await reverseErpJournal(clerk, posted.id, command);
        expect(reversal).toEqual(expect.objectContaining({ memo: 'Entered twice', replayed: false }));
        expect(await reverseErpJournal(clerk, posted.id, command)).toEqual(expect.objectContaining({ id: reversal.id, replayed: true }));
        expect(await refusal(reverseErpJournal(clerk, posted.id, { ...command, memo: 'Another reason' }))).toEqual(refusedAs(409, 'ERP_JOURNAL_COMMAND_REUSED'));
        expect(await prisma.erpJournal.count({ where: { bookId, kind: 'REVERSAL' } })).toBe(1);
        expect(await auditOf(reversal.id, 'ERP_JOURNAL_REVERSAL_DRAFTED')).toHaveLength(1);

        const lev = await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2025-12-20', lines: cashSale('30.00') });
        await postErpJournal(clerk, lev.id, { expectedVersion: 1 });
        expect(await refusal(reverseErpJournal(clerk, lev.id, { commandId: cmd(), entryDate: '2026-01-11' }))).toEqual(refusedAs(409, 'ERP_JOURNAL_PERIOD_MISMATCH'));
        // In the lev period it is reversed as usual.
        expect((await reverseErpJournal(clerk, lev.id, { commandId: cmd(), entryDate: '2025-12-21' })).currency).toBe('BGN');
    });

    it('pages a book\'s journals newest first and filters by status and period', async () => {
        const { bookId } = await chart();
        const made: string[] = [];
        for (const entryDate of ['2025-12-05', '2026-01-05', '2026-01-06']) {
            made.push((await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate, lines: cashSale('2.00') })).id);
        }
        await postErpJournal(clerk, made[1], { expectedVersion: 1 });
        const page1 = await listErpJournals(reader, bookId, { limit: 2 });
        expect(page1.items.map((j) => j.id)).toEqual([made[2], made[1]]);
        expect(page1.nextCursor).toBe(made[1]);
        const page2 = await listErpJournals(reader, bookId, { limit: 2, cursor: page1.nextCursor as string });
        expect(page2).toEqual({ items: [expect.objectContaining({ id: made[0] })], nextCursor: null });
        expect((await listErpJournals(reader, bookId, { status: 'POSTED' })).items.map((j) => j.id)).toEqual([made[1]]);
        expect((await listErpJournals(reader, bookId, { periodCode: '2025-12' })).items.map((j) => j.id)).toEqual([made[0]]);
        expect((await listErpJournals(reader, bookId, { status: 'DISCARDED' })).items).toEqual([]);
    });
});

// ─── Source documents and the brake ───────────────────────────────────────

describe('ERP source documents at their edges', () => {
    const sale = (customerId: string, extra: Partial<ErpSourcePostingInput> = {}): ErpSourcePostingInput => ({
        eventId: evt(), sourceSystem: 'SALES', documentType: 'INVOICE', sourceId: `INV-${randomUUID().slice(0, 8)}`, revision: 1, effectType: 'REVENUE',
        subledger: 'RECEIVABLE', entryDate: '2026-01-15',
        lines: [line('411', 'DEBIT', '120.00', { customerId, documentRef: 'INV-1' }), line('702', 'CREDIT', '100.00'), line('4532', 'CREDIT', '20.00')],
        alsoKeeps: ['VAT'],
        ...extra,
    });

    it('refuses a source that does not name itself, and a line that names the wrong party', async () => {
        const { bookId } = await chart();
        const customer = await createErpCustomer(clerk, { legalName: 'Party Check OOD', countryCode: 'BG' });
        const supplier = await createErpSupplier(clerk, { legalName: 'Party Check Supply OOD', countryCode: 'BG' });
        const post = (extra: Record<string, unknown>) => refusal(postErpSourceEvent(clerk, bookId, wrong<ErpSourcePostingInput>({ ...sale(customer.id), ...extra })));
        const heads: Array<[string, Record<string, unknown>]> = [
            ['eventId', { eventId: '  ' }],
            ['eventId', { eventId: 5 }],
            ['eventId', { eventId: 'e'.repeat(201) }],
            ['sourceSystem', { sourceSystem: 'sales' }],
            ['documentType', { documentType: undefined }],
            ['effectType', { effectType: 'X' }],
            ['sourceId', { sourceId: ' ' }],
            ['sourceId', { sourceId: 9 }],
            ['sourceId', { sourceId: 's'.repeat(121) }],
            ['revision', { revision: 0 }],
            ['revision', { revision: 1.5 }],
            ['subledger', { subledger: 'CASH' }],
            ['alsoKeeps', { alsoKeeps: ['BANK'] }],
            // Only a document a subledger keeps also keeps VAT.
            ['alsoKeeps', { subledger: undefined }],
            ['alsoKeeps', { subledger: 'VAT' }],
        ];
        for (const [field, extra] of heads) expect(await post(extra)).toEqual(fieldInvalid(field));

        const party = (first: ErpJournalLineInput, subledger: 'RECEIVABLE' | 'PAYABLE') => post({ subledger, lines: [first, line('501', first.side === 'DEBIT' ? 'CREDIT' : 'DEBIT', '1.00')] });
        const mismatch = (field: string, message: RegExp) => expect.objectContaining({ status: 400, reason: 'ERP_PARTY_MISMATCH', field: `lines.0.${field}`, message: expect.stringMatching(message) });
        const ar = (extra: Partial<ErpJournalLineInput>) => line('411', 'DEBIT', '1.00', extra);
        const ap = (extra: Partial<ErpJournalLineInput>) => line('401', 'CREDIT', '1.00', extra);
        expect(await party(ar({ customerId: customer.id, supplierId: supplier.id }), 'RECEIVABLE')).toEqual(mismatch('customerId', /one customer or one supplier/));
        expect(await party(ar({ customerId: supplier.id }), 'RECEIVABLE')).toEqual(mismatch('customerId', /No such customer/));
        expect(await party(ap({ supplierId: customer.id }), 'PAYABLE')).toEqual(mismatch('supplierId', /No such supplier/));
        expect(await party(ap({}), 'PAYABLE')).toEqual(mismatch('supplierId', /name the supplier/));
        expect(await party(line('702', 'CREDIT', '1.00', { customerId: customer.id }), 'RECEIVABLE')).toEqual(mismatch('customerId', /only on a receivable/));
        expect(await party(line('602', 'DEBIT', '1.00', { supplierId: supplier.id, costCenter: 'HQ', department: 'OPS' }), 'PAYABLE')).toEqual(mismatch('supplierId', /only on a payable/));
        expect(await prisma.erpSourceEvent.count({ where: { bookId } })).toBe(0);
    });

    it('lets a sale keep its VAT only when it says so, and a bill write what is owed', async () => {
        const { bookId } = await chart();
        const customer = await createErpCustomer(clerk, { legalName: 'Vat Sale OOD', countryCode: 'BG' });
        const supplier = await createErpSupplier(clerk, { legalName: 'Bill Supply OOD', countryCode: 'BG' });
        const refused = await refusal(postErpSourceEvent(clerk, bookId, sale(customer.id, { alsoKeeps: [] })));
        expect(refused).toEqual(refusedAs(409, 'ERP_CONTROL_ACCOUNT_PROTECTED'));
        expect(refused.details?.accountCode).toBe('4532');
        const invoice = sale(customer.id, { alsoKeeps: ['VAT', 'VAT'], documentDate: '2026-01-14', memo: 'Invoice one' });
        const posted = await postErpSourceEvent(clerk, bookId, invoice);
        expect(posted).toEqual(expect.objectContaining({ status: 'POSTED', documentDate: '2026-01-14', memo: 'Invoice one', total: '120.00' }));
        // Naming VAT once or twice is the same document.
        expect(await postErpSourceEvent(clerk, bookId, { ...invoice, alsoKeeps: ['VAT'] })).toEqual(expect.objectContaining({ id: posted.id, replayed: true }));

        const bill = await postErpSourceEvent(clerk, bookId, {
            eventId: evt(), sourceSystem: 'PURCHASE', documentType: 'BILL', sourceId: 'BILL-1', revision: 1, effectType: 'EXPENSE', subledger: 'PAYABLE',
            entryDate: '2026-01-16', lines: [line('602', 'DEBIT', '50.00', { costCenter: 'HQ', department: 'OPS' }), line('401', 'CREDIT', '50.00', { supplierId: supplier.id })],
        });
        expect(await prisma.erpOpenItem.findMany({ where: { journalId: bill.id }, select: { counterpartyKind: true, supplierId: true, customerId: true, signedMinor: true } }))
            .toEqual([{ counterpartyKind: 'SUPPLIER', supplierId: supplier.id, customerId: null, signedMinor: -5000 }]);
    });

    it('takes a later revision only over a reversed one, and never an older one after it', async () => {
        const { bookId } = await chart();
        const customer = await createErpCustomer(clerk, { legalName: 'Revision OOD', countryCode: 'BG' });
        const rev1 = sale(customer.id);
        const first = await postErpSourceEvent(clerk, bookId, rev1);
        const amended = { ...rev1, eventId: evt(), revision: 3, memo: 'Amended' };
        const live = await refusal(postErpSourceEvent(clerk, bookId, amended));
        expect(live).toEqual(refusedAs(409, 'ERP_SOURCE_EARLIER_REVISION_LIVE'));
        expect(live.details).toEqual(expect.objectContaining({ journalId: first.id, revision: 1 }));

        // A drafted reversal is not enough; a posted one frees the document.
        const reversal = await reverseErpJournal(clerk, first.id, { commandId: cmd(), entryDate: '2026-01-20' });
        expect(await refusal(postErpSourceEvent(clerk, bookId, amended))).toEqual(refusedAs(409, 'ERP_SOURCE_EARLIER_REVISION_LIVE'));
        await postErpJournal(controller, reversal.id, { expectedVersion: 1 });
        const third = await postErpSourceEvent(clerk, bookId, amended);
        expect(third).toEqual(expect.objectContaining({ status: 'POSTED', replayed: false }));

        const late = await refusal(postErpSourceEvent(clerk, bookId, { ...rev1, eventId: evt(), revision: 2, memo: 'Arrived late' }));
        expect(late).toEqual(refusedAs(409, 'ERP_SOURCE_REVISION_SUPERSEDED'));
        expect(late.details).toEqual(expect.objectContaining({ journalId: third.id, revision: 3 }));
        expect((await auditOf(third.id, 'ERP_SOURCE_EVENT_REFUSED')).map((r) => [r.details.refusal, r.details.blockingRevision])).toEqual([['ERP_SOURCE_REVISION_SUPERSEDED', 3]]);
        expect(await prisma.erpJournal.count({ where: { bookId, kind: 'SOURCE' } })).toBe(2);
    });

    it('leaves a document touching a restricted account as a draft for a second person', async () => {
        const { bookId } = await chart();
        const drafted = await postErpSourceEvent(clerk, bookId, {
            eventId: evt(), sourceSystem: 'TREASURY', documentType: 'CAPITAL', sourceId: 'CAP-1', revision: 1, effectType: 'CONTRIBUTION',
            entryDate: '2026-01-15', lines: [line('501', 'DEBIT', '500.00'), line('101', 'CREDIT', '500.00')],
        });
        expect(drafted).toEqual(expect.objectContaining({ status: 'DRAFT', restricted: true, number: null, replayed: false }));
        expect(drafted.source).toEqual(expect.objectContaining({ subledger: 'NONE' }));
        expect(await auditOf(drafted.id, 'ERP_JOURNAL_DRAFTED')).toHaveLength(1);
        expect(await auditOf(drafted.id, 'ERP_JOURNAL_POSTED')).toHaveLength(0);
        expect(await postErpJournal(controller, drafted.id, { expectedVersion: 1 })).toEqual(expect.objectContaining({ status: 'POSTED', approvedByUserId: w.user.controller }));
    });

    it('asks the caller\'s precondition before a new journal and never on a replay', async () => {
        const { bookId } = await chart();
        const customer = await createErpCustomer(clerk, { legalName: 'Precondition OOD', countryCode: 'BG' });
        const voided = async () => {
            throw new ConflictError('The document was voided.', { reason: 'TEST_DOCUMENT_VOIDED' });
        };
        const invoice = sale(customer.id);
        expect(await refusal(postErpSourceEvent(clerk, bookId, { ...invoice, precondition: voided }))).toEqual(refusedAs(409, 'TEST_DOCUMENT_VOIDED'));
        expect(await prisma.erpSourceEvent.count({ where: { bookId } })).toBe(0);
        const posted = await postErpSourceEvent(clerk, bookId, invoice);
        expect(await postErpSourceEvent(clerk, bookId, { ...invoice, precondition: voided })).toEqual(expect.objectContaining({ id: posted.id, replayed: true }));
    });

    it('stops new postings while the brake is on, and nothing else', async () => {
        const { bookId } = await chart();
        const customer = await createErpCustomer(clerk, { legalName: 'Paused OOD', countryCode: 'BG' });
        const before = sale(customer.id);
        const posted = await postErpSourceEvent(clerk, bookId, before);
        brakes.posting = false;
        const draft = await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-10', lines: cashSale('6.00') });
        expect(await refusal(postErpJournal(clerk, draft.id, { expectedVersion: 1 }))).toEqual(refusedAs(409, 'ERP_POSTING_PAUSED'));
        expect(await refusal(postErpSourceEvent(clerk, bookId, sale(customer.id)))).toEqual(refusedAs(409, 'ERP_POSTING_PAUSED'));
        // What was posted still answers, and a draft may still be dropped.
        expect(await postErpSourceEvent(clerk, bookId, before)).toEqual(expect.objectContaining({ id: posted.id, replayed: true }));
        expect((await discardErpJournal(clerk, draft.id, { expectedVersion: 1 })).status).toBe('DISCARDED');
        expect(await prisma.erpJournal.count({ where: { bookId, status: 'POSTED' } })).toBe(1);
        brakes.posting = true;
        expect((await postErpSourceEvent(clerk, bookId, sale(customer.id))).status).toBe('POSTED');
    });

    it('keeps an opening\'s own document day and memo in what makes it the same opening', async () => {
        const { bookId } = await chart();
        const opening = { entryDate: '2026-01-01', documentDate: '2025-12-31', lines: [line('501', 'DEBIT', '10.00'), line('101', 'CREDIT', '10.00')] };
        const draft = await importErpOpening(owner, bookId, opening);
        expect(draft).toEqual(expect.objectContaining({ documentDate: '2025-12-31', replayed: false }));
        expect(await importErpOpening(controller, bookId, opening)).toEqual(expect.objectContaining({ id: draft.id, replayed: true }));
        const other = await refusal(importErpOpening(owner, bookId, { ...opening, documentDate: undefined }));
        expect(other).toEqual(refusedAs(409, 'ERP_OPENING_IN_REVIEW'));
        expect(other.details?.journalId).toBe(draft.id);
        expect(await refusal(importErpOpening(owner, bookId, { ...opening, controlTotals: { cash: '10.00' } }))).toEqual(fieldInvalid('controlTotals.cash'));
        expect((await auditOf(draft.id, 'ERP_OPENING_IMPORTED')).map((r) => r.details.matched)).toEqual([true]);
    });
});

// ─── Imports ──────────────────────────────────────────────────────────────

describe('ERP master-record imports at their edges', () => {
    const vat = (registrationNumber: string) => ({ registrationKind: 'VAT' as const, countryCode: 'BG', registrationNumber, validFrom: '2026-01-01' });
    const key = () => `imp-${randomUUID()}`;
    const outcomeOf = (r: { outcomes: Array<{ outcome: string; code?: string; recordId?: string }> }) => r.outcomes.map((o) => [o.outcome, o.code ?? null, o.recordId ?? null]);

    it('refuses an import without its key, kind or lines, and stores no batch', async () => {
        const good: ErpImportInput = { importKey: key(), importKind: 'CUSTOMERS', lines: [{ legalName: 'Unwritten OOD', countryCode: 'BG' }] };
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ importKey: 'short' }, 'ERP_IMPORT_KEY_REQUIRED'],
            [{ importKey: 'k'.repeat(201) }, 'ERP_IMPORT_KEY_REQUIRED'],
            [{ importKey: undefined }, 'ERP_IMPORT_KEY_REQUIRED'],
            [{ importKind: 'VENDORS' }, 'ERP_FIELD_INVALID'],
            [{ lines: [] }, 'ERP_IMPORT_SIZE'],
            [{ lines: 'a file' }, 'ERP_IMPORT_SIZE'],
            [{ lines: Array.from({ length: 1001 }, () => good.lines[0]) }, 'ERP_IMPORT_SIZE'],
        ];
        for (const [change, reason] of cases) {
            expect(await refusal(importErpMasterRecords(clerk, wrong<ErpImportInput>({ ...good, ...change })))).toEqual(refusedAs(400, reason));
        }
        expect(await refusal(importErpMasterRecords(reader, good))).toEqual(refusedAs(403, 'ERP_RECORDS_MANAGE_REQUIRED'));
        expect(await prisma.erpImportBatch.count({ where: { tenantId: w.T1, importKey: good.importKey } })).toBe(0);
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1, legalNameKey: 'unwritten ood' } })).toBe(0);
    });

    it('matches a customer by its registration, never by overwriting, and refuses a line that does not read', async () => {
        const known = await createErpCustomer(clerk, { legalName: 'Known Buyer OOD', countryCode: 'BG' });
        await addErpTaxRegistration(clerk, { customerId: known.id }, vat('410000001'));
        const supplier = await createErpSupplier(clerk, { legalName: 'Registered Supply OOD', countryCode: 'BG' });
        await addErpTaxRegistration(clerk, { supplierId: supplier.id }, vat('410000002'));

        const result = await importErpMasterRecords(clerk, {
            importKey: key(), importKind: 'CUSTOMERS',
            lines: wrong<ErpImportInput['lines']>([
                { legalName: 'KNOWN buyer OOD', countryCode: 'BG', currency: 'USD', registrations: [vat('BG410000001')] },
                { legalName: 'Another Buyer OOD', countryCode: 'BG', registrations: [vat('410000001')] },
                { legalName: 'Buyer That Supplies OOD', countryCode: 'BG', registrations: [vat('410000002')] },
                { legalName: 'Known Buyer OOD', countryCode: 'BG' },
                { legalName: 'New Buyer OOD', countryCode: 'BG', registrations: [vat('410000003')] },
                { legalName: 'Bad Number OOD', countryCode: 'BG', registrations: [vat('?')] },
                null,
            ]),
        });
        const created = await prisma.erpCustomer.findFirstOrThrow({ where: { tenantId: w.T1, legalNameKey: 'new buyer ood' }, orderBy: { id: 'asc' } });
        expect(outcomeOf(result)).toEqual([
            ['UNCHANGED', null, known.id],
            ['CONFLICT', 'ERP_TAX_REGISTRATION_TAKEN', known.id],
            // A supplier holds the number: the line names no customer to look at.
            ['CONFLICT', 'ERP_TAX_REGISTRATION_TAKEN', null],
            ['CONFLICT', 'ERP_IMPORT_POSSIBLE_DUPLICATE', known.id],
            ['CREATED', null, created.id],
            ['REFUSED', 'ERP_FIELD_INVALID', null],
            ['REFUSED', 'ERP_IMPORT_LINE_UNREADABLE', null],
        ]);
        expect(result.counts).toEqual({ CREATED: 1, UNCHANGED: 1, CONFLICT: 3, REFUSED: 2 });
        // The matched customer kept its name and currency; the new one came in by import with its number.
        expect(await prisma.erpCustomer.findUniqueOrThrow({ where: { id: known.id }, select: { legalName: true, currency: true, version: true } }))
            .toEqual({ legalName: 'Known Buyer OOD', currency: 'EUR', version: 1 });
        expect(created.source).toBe('IMPORT');
        expect(await prisma.erpTaxRegistration.findMany({ where: { customerId: created.id }, select: { registrationNumber: true, validTo: true } }))
            .toEqual([{ registrationNumber: '410000003', validTo: null }]);
        const audit = await auditOf(result.batchId, 'ERP_IMPORT_APPLIED');
        expect(audit).toHaveLength(1);
        expect(audit[0].details).toEqual(expect.objectContaining({ importKind: 'CUSTOMERS', CREATED: 1, UNCHANGED: 1, CONFLICT: 3, REFUSED: 2 }));
        expect(JSON.stringify(audit[0].details)).not.toMatch(/buyer/i);
    });

    it('asks a supplier line about the vendor register, and links one supplier to one vendor', async () => {
        const vendor = await prisma.vendor.create({ data: { tenantId: w.T1, name: 'Register Vendor EOOD' } });
        const gone = await prisma.vendor.create({ data: { tenantId: w.T1, name: 'Removed Vendor EOOD', deletedAt: new Date() } });
        const result = await importErpMasterRecords(clerk, {
            importKey: key(), importKind: 'SUPPLIERS',
            lines: [
                { legalName: 'register vendor EOOD', countryCode: 'BG' },
                { legalName: 'Unknown Link EOOD', countryCode: 'BG', vendorId: 'no-such-vendor' },
                { legalName: 'Removed Link EOOD', countryCode: 'BG', vendorId: gone.id },
                { legalName: 'Register Vendor EOOD', countryCode: 'BG', vendorId: vendor.id, paymentTermsDays: 14 },
                { legalName: 'Second Claim EOOD', countryCode: 'BG', vendorId: vendor.id },
                { legalName: 'Register Vendor EOOD', countryCode: 'RO', notTheVendor: true },
            ],
        });
        const linked = await prisma.erpSupplier.findFirstOrThrow({ where: { tenantId: w.T1, vendorId: vendor.id }, orderBy: { id: 'asc' } });
        const namesake = await prisma.erpSupplier.findFirstOrThrow({ where: { tenantId: w.T1, legalNameKey: 'register vendor eood', countryCode: 'RO' }, orderBy: { id: 'asc' } });
        expect(outcomeOf(result)).toEqual([
            ['CONFLICT', 'ERP_SUPPLIER_VENDOR_MATCH', null],
            ['CONFLICT', 'ERP_SUPPLIER_VENDOR_UNKNOWN', null],
            ['CONFLICT', 'ERP_SUPPLIER_VENDOR_UNKNOWN', null],
            ['CREATED', null, linked.id],
            ['CONFLICT', 'ERP_SUPPLIER_VENDOR_TAKEN', linked.id],
            ['CREATED', null, namesake.id],
        ]);
        expect(linked).toEqual(expect.objectContaining({ paymentTermsDays: 14, source: 'IMPORT' }));
        expect(namesake.vendorId).toBeNull();
    });

    it('leaves an item whose SKU is taken under another name as it is', async () => {
        const unit = await createErpUnit(clerk, { unitCode: 'box', unitLabel: 'Box' });
        const item = await createErpItem(clerk, { sku: 'TAKEN-1', itemLabel: 'Blue widget', unitId: unit.id, listPrice: '3.00', vatRateBp: 2000 });
        const result = await importErpMasterRecords(clerk, {
            importKey: key(), importKind: 'ITEMS', lines: [{ sku: 'TAKEN-1', itemLabel: 'Red widget', unitId: unit.id, listPrice: '9.00', vatRateBp: 900 }],
        });
        expect(outcomeOf(result)).toEqual([['CONFLICT', 'ERP_ITEM_SKU_TAKEN', item.id]]);
        expect(await prisma.erpItem.findUniqueOrThrow({ where: { id: item.id }, select: { itemLabel: true, listPrice: true, version: true } }))
            .toEqual({ itemLabel: 'Blue widget', listPrice: '3.00', version: 1 });
    });
});

/**
 * P15.3a — TRACE AND CORRECT (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: the release gate (an opening of €1,000 cash and €600
 * inventory against €1,600 equity gives a trial balance of €1,600 on each
 * side, a duplicate opening changes nothing, every line traces to its
 * source); an account's ledger with running balances and turnover, a page at
 * a time; a committed mistake corrected by a linked reversal and a separate
 * correction, both traced; the general ledger and the receivables subledger
 * agreeing by source and currency; the posting brake pausing new posting
 * while every report stays open; another workspace and a workspace without
 * ERP seeing nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { draftErpJournal, importErpOpening, postErpJournal, postErpSourceEvent, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import {
    getErpAccountLedger,
    getErpSubledgerReconciliation,
    getErpTrialBalance,
    traceErpJournalLine,
} from '@/app-layer/usecases/erp/ledger-reports';
import type { RequestContext } from '@/app-layer/types';

let mockPostingActive = true;
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return mockPostingActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erprp');

beforeAll(() => w.setUp());
afterEach(() => {
    mockPostingActive = true;
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpDimensionValue.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

let seq = 0;
const cmd = () => `cmd-${Date.now()}-${++seq}`;

async function chart(ctx: RequestContext, code: string, taxpayerId: string) {
    const book = await createErpBook(ctx, { code, entityLabel: `Report Test ${code} AD`, taxpayerId, openingPeriod: '2026-01' });
    const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(ctx, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('501', 'DEBIT');
    await acct('304', 'DEBIT', { controlKind: 'INVENTORY' });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('602', 'DEBIT');
    await acct('702', 'CREDIT');
    await acct('101', 'CREDIT', { restricted: true });
    return book;
}

const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string, extra: Record<string, unknown> = {}) =>
    ({ accountCode, side, amount, ...extra });

const gate = { entryDate: '2026-01-01', memo: 'Opening balances', lines: [line('501', 'DEBIT', '1000.00'), line('304', 'DEBIT', '600.00'), line('101', 'CREDIT', '1600.00')] };

/** Open a book with the release gate's opening, posted by a second person. */
async function opened(code: string, taxpayerId: string) {
    const owner = await w.ctxOf(w.T1, 'owner');
    const controller = await w.ctxOf(w.T1, 'controller');
    const book = await chart(owner, code, taxpayerId);
    const draft = await importErpOpening(owner, book.id, gate);
    await postErpJournal(controller, draft.id, { expectedVersion: 1 });
    return { book, opening: draft.id, owner, controller };
}

describe('ERP ledger reports (P15.3a)', () => {
    it('passes the release gate: €1,600 on each side, a duplicate opening changes nothing, every line traced', async () => {
        const { book, opening, owner } = await opened('RP1', '200000201');
        const reader = await w.ctxOf(w.T1, 'reader');
        const tb = await getErpTrialBalance(reader, book.id, { from: '2026-01', to: '2026-01' });
        expect(tb.window).toEqual({ from: '2026-01', to: '2026-01' });
        expect(tb.currencies).toHaveLength(1);
        const eur = tb.currencies[0];
        expect(eur.currency).toBe('EUR');
        expect(eur.balanced).toBe(true);
        expect(eur.totals).toEqual(expect.objectContaining({ debit: '1600.00', credit: '1600.00', closingDebit: '1600.00', closingCredit: '1600.00' }));
        expect(eur.rows.map((r) => [r.code, r.closingDebit, r.closingCredit])).toEqual([
            ['101', '0.00', '1600.00'], ['304', '600.00', '0.00'], ['501', '1000.00', '0.00'],
        ]);

        // The same opening again changes nothing.
        expect(await importErpOpening(owner, book.id, gate)).toEqual(expect.objectContaining({ id: opening, replayed: true }));
        expect(await getErpTrialBalance(reader, book.id, { from: '2026-01', to: '2026-01' })).toEqual(tb);

        // Every line traces to the opening source.
        const lines = await prisma.erpJournalLine.findMany({ where: { journalId: opening }, select: { id: true } });
        for (const l of lines) {
            const trace = await traceErpJournalLine(reader, l.id);
            expect(trace.journal).toEqual(expect.objectContaining({ id: opening, kind: 'OPENING', status: 'POSTED', number: 1 }));
            expect(trace.source).toEqual(expect.objectContaining({ sourceSystem: 'OPENING', documentType: 'BALANCES', sourceId: book.id, revision: 1 }));
        }
        // A later window brings the opening forward.
        const feb = await getErpTrialBalance(reader, book.id, { from: '2026-02', to: '2026-02' });
        expect(await reasonOf(getErpTrialBalance(reader, book.id, { from: '2026-03', to: '2026-02' }))).toBe('ERP_FIELD_INVALID');
        expect(feb.currencies[0].totals).toEqual(expect.objectContaining({ openingDebit: '1600.00', openingCredit: '1600.00', debit: '0.00', credit: '0.00' }));
    });

    it('reads an account ledger with running balances, turnover and pages', async () => {
        const { book, owner } = await opened('RP2', '200000202');
        for (const [i, amount] of ['10.00', '20.00', '30.00'].entries()) {
            const d = await draftErpJournal(owner, book.id, { commandId: cmd(), entryDate: `2026-01-1${i}`, lines: [line('602', 'DEBIT', amount), line('501', 'CREDIT', amount)] });
            await postErpJournal(owner, d.id, { expectedVersion: 1 });
        }
        const cash = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: book.id, code: '501' } });
        const reader = await w.ctxOf(w.T1, 'reader');
        const all = await getErpAccountLedger(reader, cash.id, { from: '2026-01', to: '2026-01' });
        expect(all.items.map((i) => [i.debit, i.credit, i.balance])).toEqual([
            ['1000.00', '0.00', '1000.00'], ['0.00', '10.00', '990.00'], ['0.00', '20.00', '970.00'], ['0.00', '30.00', '940.00'],
        ]);
        expect(all.currencies).toEqual([expect.objectContaining({ currency: 'EUR', debit: '1000.00', credit: '60.00', closingDebit: '940.00' })]);
        expect(all.items[1].source).toEqual(expect.objectContaining({ sourceSystem: 'MANUAL', documentType: 'JOURNAL' }));

        // A page at a time, the running balance continues from the page before.
        const first = await getErpAccountLedger(reader, cash.id, { limit: 2 });
        expect(first.items.map((i) => i.balance)).toEqual(['1000.00', '990.00']);
        const second = await getErpAccountLedger(reader, cash.id, { limit: 2, cursor: first.nextCursor ?? undefined });
        expect(second.items.map((i) => i.balance)).toEqual(['970.00', '940.00']);
        expect(second.nextCursor).toBeNull();
        expect(await reasonOf(getErpAccountLedger(reader, cash.id, { cursor: 'not-a-line' }))).toBe('ERP_FIELD_INVALID');
    });

    it('corrects a committed mistake by a linked reversal and a separate correction, each traced', async () => {
        const { book, owner, controller } = await opened('RP3', '200000203');
        const wrong = await draftErpJournal(owner, book.id, { commandId: cmd(), entryDate: '2026-01-05', lines: [line('602', 'DEBIT', '99.00'), line('501', 'CREDIT', '99.00')] });
        await postErpJournal(owner, wrong.id, { expectedVersion: 1 });
        const reversal = await reverseErpJournal(owner, wrong.id, { commandId: cmd(), entryDate: '2026-01-06' });
        await postErpJournal(controller, reversal.id, { expectedVersion: reversal.version });
        const fixed = await draftErpJournal(owner, book.id, {
            commandId: cmd(), entryDate: '2026-01-06', correctsJournalId: wrong.id, lines: [line('602', 'DEBIT', '9.90'), line('501', 'CREDIT', '9.90')],
        });
        await postErpJournal(owner, fixed.id, { expectedVersion: 1 });

        const reader = await w.ctxOf(w.T1, 'reader');
        const tb = await getErpTrialBalance(reader, book.id);
        const row = (code: string) => tb.currencies[0].rows.find((r) => r.code === code);
        expect(row('602')).toEqual(expect.objectContaining({ debit: '108.90', credit: '99.00', closingDebit: '9.90' }));
        expect(tb.currencies[0].balanced).toBe(true);

        const wrongLine = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId: wrong.id, lineNo: 1 } });
        expect((await traceErpJournalLine(reader, wrongLine.id)).journal.reversedBy).toEqual(expect.objectContaining({ id: reversal.id, status: 'POSTED' }));
        const fixedLine = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId: fixed.id, lineNo: 1 } });
        expect((await traceErpJournalLine(reader, fixedLine.id)).journal.correctsJournalId).toBe(wrong.id);
        const revLine = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId: reversal.id, lineNo: 1 } });
        const revTrace = await traceErpJournalLine(reader, revLine.id);
        expect(revTrace.journal).toEqual(expect.objectContaining({ kind: 'REVERSAL', reversesJournalId: wrong.id, approvedByUserId: controller.userId }));
        expect(revTrace.source).toEqual(expect.objectContaining({ sourceSystem: 'REVERSAL', sourceId: wrong.id }));
    });

    it('agrees the general ledger with the receivables subledger by source and currency', async () => {
        const { book, owner } = await opened('RP4', '200000204');
        const customer = await createErpCustomer(owner, { legalName: 'Report Customer OOD', countryCode: 'BG' });
        await postErpSourceEvent(owner, book.id, {
            eventId: 'evt-rp4-1', sourceSystem: 'SALES', documentType: 'INVOICE', sourceId: 'INV-RP4-1', revision: 1, effectType: 'ISSUE',
            subledger: 'RECEIVABLE', entryDate: '2026-01-20',
            lines: [line('411', 'DEBIT', '120.00', { customerId: customer.id, documentRef: 'INV-RP4-1' }), line('702', 'CREDIT', '120.00')],
        });
        const reader = await w.ctxOf(w.T1, 'reader');
        const rec = await getErpSubledgerReconciliation(reader, book.id);
        expect(rec.agrees).toBe(true);
        expect(rec.rows).toEqual([expect.objectContaining({ code: '411', currency: 'EUR', sourceSystem: 'SALES', ledger: '120.00', subledger: '120.00', agrees: true })]);
    });

    it('pauses new posting under the brake while drafts, replays and every report stay open', async () => {
        const { book, owner } = await opened('RP5', '200000205');
        const d = await draftErpJournal(owner, book.id, { commandId: cmd(), entryDate: '2026-01-07', lines: [line('602', 'DEBIT', '5.00'), line('501', 'CREDIT', '5.00')] });
        const invoice = {
            eventId: 'evt-rp5-1', sourceSystem: 'SALES', documentType: 'INVOICE', sourceId: 'INV-RP5-1', revision: 1, effectType: 'ISSUE',
            entryDate: '2026-01-20', lines: [line('602', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')],
        };
        const posted = await postErpSourceEvent(owner, book.id, invoice);
        mockPostingActive = false;
        expect(await reasonOf(postErpJournal(owner, d.id, { expectedVersion: 1 }))).toBe('ERP_POSTING_PAUSED');
        expect(await reasonOf(postErpSourceEvent(owner, book.id, { ...invoice, eventId: 'evt-rp5-2', sourceId: 'INV-RP5-2' }))).toBe('ERP_POSTING_PAUSED');
        // A posting already made still answers; drafting and reading carry on.
        expect(await postErpSourceEvent(owner, book.id, { ...invoice, eventId: 'evt-rp5-1b' })).toEqual(expect.objectContaining({ id: posted.id, duplicate: true }));
        await draftErpJournal(owner, book.id, { commandId: cmd(), entryDate: '2026-01-08', lines: [line('602', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] });
        const tb = await getErpTrialBalance(owner, book.id);
        expect(tb.postingActive).toBe(false);
        expect(tb.currencies[0].totals.closingDebit).toBe('1601.00');
        expect(await prisma.erpJournal.count({ where: { bookId: book.id, status: 'POSTED' } })).toBe(2);
        mockPostingActive = true;
        expect(await postErpJournal(owner, d.id, { expectedVersion: 1 })).toEqual(expect.objectContaining({ status: 'POSTED' }));
    });

    it('shows another workspace nothing and a workspace without ERP nothing', async () => {
        const { book } = await opened('RP6', '200000206');
        const cash = await prisma.erpAccount.findFirstOrThrow({ where: { bookId: book.id, code: '501' } });
        const line1 = await prisma.erpJournalLine.findFirstOrThrow({ where: { bookId: book.id } });
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(getErpTrialBalance(other, book.id))).toBe('status-404');
        expect(await reasonOf(getErpAccountLedger(other, cash.id))).toBe('status-404');
        expect(await reasonOf(traceErpJournalLine(other, line1.id))).toBe('status-404');
        expect(await reasonOf(getErpSubledgerReconciliation(other, book.id))).toBe('status-404');
        const none = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(getErpTrialBalance(none, book.id))).toBe('MODULE_NOT_GRANTED');
        expect(await reasonOf(traceErpJournalLine(none, line1.id))).toBe('MODULE_NOT_GRANTED');
    });
});

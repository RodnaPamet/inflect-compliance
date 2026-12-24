/**
 * P15.1b — OPENING BALANCES (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: a book's opening comes in as one restricted OPENING
 * draft whose every line traces to the opening source; the same opening
 * imported again changes nothing; a different one beside a live opening is
 * refused; open receivables and payables that do not sum to the declared
 * control balances keep the opening in review; a second person who may
 * approve posts it, the drafter never; another workspace sees nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { discardErpJournal, getErpJournal, importErpOpening, postErpJournal } from '@/app-layer/usecases/erp/journals';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpop');

beforeAll(() => w.setUp());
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

async function chart(ctx: RequestContext, code: string, taxpayerId: string) {
    const book = await createErpBook(ctx, { code, entityLabel: `Opening Test ${code} AD`, taxpayerId, openingPeriod: '2026-01' });
    const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(ctx, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('501', 'DEBIT');
    await acct('304', 'DEBIT', { controlKind: 'INVENTORY' });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('101', 'CREDIT', { restricted: true });
    return book;
}

const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string, extra: Record<string, unknown> = {}) =>
    ({ accountCode, side, amount, ...extra });

const gate = { entryDate: '2026-01-01', memo: 'Opening balances', lines: [line('501', 'DEBIT', '1000.00'), line('304', 'DEBIT', '600.00'), line('101', 'CREDIT', '1600.00')] };

describe('ERP opening balances (P15.1b)', () => {
    it('imports €1,000 cash and €600 inventory against €1,600 equity once, traced to its source, posted by a second person', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const controller = await w.ctxOf(w.T1, 'controller');
        const book = await chart(clerk, 'OP1', '200000101');

        const draft = await importErpOpening(owner, book.id, gate);
        expect(draft).toEqual(expect.objectContaining({ kind: 'OPENING', status: 'DRAFT', restricted: true, total: '1600.00', lineCount: 3, replayed: false }));
        expect(draft.source).toEqual(expect.objectContaining({ sourceSystem: 'OPENING', documentType: 'BALANCES', sourceId: book.id, revision: 1, effectType: 'OPENING' }));
        expect(draft.openingReview).toEqual({ matched: true, mismatches: [] });

        // The same opening again changes nothing.
        const again = await importErpOpening(owner, book.id, gate);
        expect(again).toEqual(expect.objectContaining({ id: draft.id, replayed: true, version: 1 }));
        expect(await prisma.erpJournal.count({ where: { bookId: book.id } })).toBe(1);
        expect(await reasonOf(importErpOpening(owner, book.id, { ...gate, memo: 'Another opening' }))).toBe('ERP_OPENING_IN_REVIEW');

        // A clerk may import but not approve; the drafter never posts their own opening.
        expect(await reasonOf(importErpOpening(await w.ctxOf(w.T1, 'reader'), book.id, gate))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(postErpJournal(clerk, draft.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(postErpJournal(owner, draft.id, { expectedVersion: 1 }))).toBe('ERP_JOURNAL_SELF_APPROVAL');
        const posted = await postErpJournal(controller, draft.id, { expectedVersion: 1 });
        expect(posted).toEqual(expect.objectContaining({ status: 'POSTED', number: 1, approvedByUserId: controller.userId }));

        // Posted: the same opening still replays, a different one is refused, and nothing was added.
        expect((await importErpOpening(owner, book.id, gate))).toEqual(expect.objectContaining({ id: draft.id, replayed: true, status: 'POSTED' }));
        expect(await reasonOf(importErpOpening(owner, book.id, { ...gate, memo: 'Second opening' }))).toBe('ERP_OPENING_EXISTS');
        expect(await prisma.erpJournal.count({ where: { bookId: book.id } })).toBe(1);

        // Every line traces to the opening's source document.
        const lines = await prisma.erpJournalLine.findMany({ where: { journalId: draft.id }, select: { journal: { select: { source: { select: { sourceSystem: true, sourceId: true } } } } } });
        expect(lines).toHaveLength(3);
        for (const l of lines) expect(l.journal.source).toEqual({ sourceSystem: 'OPENING', sourceId: book.id });

        // Another workspace sees nothing; a workspace without ERP is refused.
        expect(await reasonOf(getErpJournal(await w.ctxOf(w.T2, 'owner2'), draft.id))).toBe('status-404');
        expect(await reasonOf(importErpOpening(await w.ctxOf(w.T3, 'owner3'), book.id, gate))).toBe('MODULE_NOT_GRANTED');
    });

    it('keeps an opening whose open receivables do not sum to the declared balance in review', async () => {
        const owner = await w.ctxOf(w.T1, 'owner');
        const controller = await w.ctxOf(w.T1, 'controller');
        const book = await chart(owner, 'OP2', '200000102');
        const customer = await createErpCustomer(owner, { legalName: 'Opening Customer OOD', countryCode: 'BG' });
        const content = {
            entryDate: '2026-01-01',
            lines: [line('411', 'DEBIT', '240.00', { customerId: customer.id, documentRef: 'INV-2025-0099' }), line('101', 'CREDIT', '240.00')],
            controlTotals: { '411': '250.00' },
        };
        const unmatched = await importErpOpening(owner, book.id, content);
        expect(unmatched.openingReview).toEqual({ matched: false, mismatches: [{ accountCode: '411', declared: '250.00', lines: '240.00' }] });
        expect(await reasonOf(postErpJournal(controller, unmatched.id, { expectedVersion: 1 }))).toBe('ERP_OPENING_UNMATCHED');
        expect(await reasonOf(importErpOpening(owner, book.id, { ...content, controlTotals: { '411': 'ten' } }))).toBe('ERP_FIELD_INVALID');

        // Discarded, the corrected opening is a new revision of the same source, and posts with its open item.
        await discardErpJournal(owner, unmatched.id, { expectedVersion: 1 });
        const corrected = await importErpOpening(owner, book.id, { ...content, controlTotals: { '411': '240.00' } });
        expect(corrected.source).toEqual(expect.objectContaining({ revision: 2 }));
        expect(corrected.openingReview?.matched).toBe(true);
        await postErpJournal(controller, corrected.id, { expectedVersion: 1 });
        expect(await prisma.erpOpenItem.findMany({ where: { journalId: corrected.id }, select: { customerId: true, signedMinor: true, documentRef: true } }))
            .toEqual([{ customerId: customer.id, signedMinor: 24000, documentRef: 'INV-2025-0099' }]);

        // A receivable left out of the declared totals is a mismatch too.
        const book3 = await chart(owner, 'OP3', '200000103');
        const missing = await importErpOpening(owner, book3.id, { ...content, controlTotals: undefined });
        expect(missing.openingReview?.mismatches).toEqual([{ accountCode: '411', declared: null, lines: '240.00' }]);
    });
});

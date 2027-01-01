/**
 * What still waits to reach the ledger by a month's end (Inflect Business
 * P18.2): draft journals, supplier bills and issued documents without a
 * journal, approved pay runs not posted, documents and source events on hold,
 * closing entries due to be reversed, and bank matches or their undoing that
 * wait for approval. Any of them can still change the month, so any of them holds the
 * final close.
 *
 * A document posts on its own day, so one that arrives after its month closed
 * waits for that month to be opened again. It holds the next close: no other
 * one would say it is missing from the books. A day before the book's first
 * month never posts and holds nothing.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { blockersOf, CLOSE_BLOCKER_REFS, closeReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseSourceReading } from '@/lib/erp/close/contract';
import { dateAsDay } from '@/lib/erp/books';
import { PAY_RUN_DOCUMENT_TYPE } from '@/lib/erp/payroll/posting';
import type { CloseScope } from '../scope';

export async function readUnpostedInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { tenantId, bookId } = scope;
    const first = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId }, orderBy: { startsOn: 'asc' }, select: { startsOn: true } });
    const byNow = { gte: first?.startsOn ?? scope.startsOn, lte: scope.endsOn };
    // A captured bill whose day could not be read counts from the day it came in.
    const undated = { documentDay: null, createdAt: { lt: new Date(scope.endsOn.getTime() + 86_400_000) } };
    const page = { orderBy: { id: 'asc' as const }, take: CLOSE_BLOCKER_REFS };
    const drafts = { tenantId, bookId, periodId: scope.periodId, status: 'DRAFT' as const };
    const captured = { tenantId, bookId, status: 'CAPTURED' as const, journalId: null, OR: [{ documentDay: byNow }, undated] };
    const approved = { tenantId, bookId, status: 'APPROVED' as const, journalId: null, documentDay: byNow };
    const issued = { tenantId, bookId, status: 'ISSUED' as const, journalId: null, taxPointDay: byNow };
    const held = { tenantId, bookId, status: 'HELD' as const, taxPointDay: byNow };
    const heldSources = { tenantId, bookId, status: 'HELD_FOR_REVIEW' as const, documentDay: byNow };
    const due = { tenantId, bookId, adjustmentStatus: 'POSTED', reversalJournalId: null, reversesOn: { not: null, lte: scope.endsOn } };

    const matches = { tenantId, bookId, matchStatus: 'PROPOSED' as const, entryDay: byNow };
    const undoings = { tenantId, bookId, matchStatus: 'UNMATCH_REQUESTED' as const, unmatchDay: byNow };
    const runs = await unpostedPayRunsInTx(db, tenantId, bookId, byNow);

    const draftCount = await db.erpJournal.count({ where: drafts });
    const draftRows = await db.erpJournal.findMany({ where: drafts, ...page, select: { id: true, version: true, entryDate: true, totalMinor: true } });
    const capturedCount = await db.erpSupplierBill.count({ where: captured });
    const capturedRows = await db.erpSupplierBill.findMany({ where: captured, ...page, select: { id: true, version: true, billNumber: true } });
    const approvedCount = await db.erpSupplierBill.count({ where: approved });
    const approvedRows = await db.erpSupplierBill.findMany({ where: approved, ...page, select: { id: true, version: true, billNumber: true } });
    const issuedCount = await db.erpSalesDocument.count({ where: issued });
    const issuedRows = await db.erpSalesDocument.findMany({ where: issued, ...page, select: { id: true, version: true, documentNumber: true } });
    const heldCount = await db.erpSalesDocument.count({ where: held });
    const heldRows = await db.erpSalesDocument.findMany({ where: held, ...page, select: { id: true, version: true, holdCode: true } });
    const heldSourceCount = await db.erpRoutedSource.count({ where: heldSources });
    const heldSourceRows = await db.erpRoutedSource.findMany({ where: heldSources, ...page, select: { id: true, version: true, holdCode: true } });
    const dueCount = await db.erpCloseAdjustment.count({ where: due });
    const dueRows = await db.erpCloseAdjustment.findMany({ where: due, ...page, select: { id: true, periodCode: true, adjustmentNo: true, reversesOn: true } });
    const matchCount = await db.erpBankMatch.count({ where: matches });
    const matchRows = await db.erpBankMatch.findMany({ where: matches, ...page, select: { id: true, version: true, entryDay: true } });
    const undoingCount = await db.erpBankMatch.count({ where: undoings });
    const undoingRows = await db.erpBankMatch.findMany({ where: undoings, ...page, select: { id: true, version: true, unmatchDay: true } });

    const runCount = await db.erpPayRun.count({ where: runs });
    const runRows = await db.erpPayRun.findMany({ where: runs, ...page, select: { id: true, version: true, periodCode: true, runNumber: true } });

    const blockers: CloseBlocker[] = [
        ...blockersOf('DRAFT_JOURNAL', draftRows.map((j) => dateAsDay(j.entryDate)), draftCount),
        ...blockersOf('BILL_NOT_APPROVED', capturedRows.map((b) => b.billNumber), capturedCount),
        ...blockersOf('BILL_NOT_POSTED', approvedRows.map((b) => b.billNumber), approvedCount),
        ...blockersOf('SALE_NOT_POSTED', issuedRows.map((d) => d.documentNumber), issuedCount),
        ...blockersOf('PAY_RUN_NOT_POSTED', runRows.map((r) => `${r.periodCode}/${r.runNumber}`), runCount),
        ...blockersOf('SALE_HELD', heldRows.map((d) => d.holdCode), heldCount),
        ...blockersOf('SOURCE_HELD', heldSourceRows.map((s) => s.holdCode), heldSourceCount),
        ...blockersOf('REVERSAL_DUE', dueRows.map((a) => `${a.periodCode}/${a.adjustmentNo}`), dueCount),
        ...blockersOf('BANK_MATCH_NOT_APPROVED', matchRows.map((m) => dateAsDay(m.entryDay)), matchCount),
        ...blockersOf('BANK_UNMATCH_NOT_APPROVED', undoingRows.map((m) => (m.unmatchDay ? dateAsDay(m.unmatchDay) : null)), undoingCount),
    ];
    const seen = (rows: ReadonlyArray<{ id: string; version?: number }>) => rows.map((r) => [r.id, r.version ?? null]);
    return closeReading('UNPOSTED', true, [], blockers, {
        drafts: seen(draftRows), captured: seen(capturedRows), approved: seen(approvedRows), issued: seen(issuedRows), held: seen(heldRows),
        heldSources: seen(heldSourceRows), due: seen(dueRows),
        counts: [draftCount, capturedCount, approvedCount, issuedCount, heldCount, heldSourceCount, dueCount],
        // Named only while there is one, so a signature given before ERP paid anybody or matched a bank line still covers the same reading.
        ...(runCount > 0 ? { payRuns: seen(runRows), payRunCount: runCount } : {}),
        ...(matchCount > 0 ? { matches: seen(matchRows), matchCount } : {}),
        ...(undoingCount > 0 ? { undoings: seen(undoingRows), undoingCount } : {}),
    });
}

/** Approved runs without a stamp looked at for a journal in one reading; any beyond it count as not posted. */
const UNSTAMPED_MAX = 500;

/**
 * Approved pay runs that owe the ledger a journal and have none posted. A
 * draft waiting for its second person is not posted. A run whose journal is
 * posted and only its stamp is missing is, and a correction that changes
 * nothing owes no journal.
 */
async function unpostedPayRunsInTx(db: PrismaTx, tenantId: string, bookId: string, accrualOn: { gte: Date; lte: Date }): Promise<Prisma.ErpPayRunWhereInput> {
    const owing = {
        tenantId, bookId, runStatus: 'APPROVED' as const, postedAt: null, accrualOn,
        obligations: { some: { OR: [{ employerMinor: { not: 0 } }, { employeeMinor: { not: 0 } }] } },
    };
    const unstamped = await db.erpPayRun.findMany({ where: owing, orderBy: { id: 'asc' }, take: UNSTAMPED_MAX, select: { id: true } });
    if (unstamped.length === 0) return owing;
    const posted = await db.erpSourceEvent.findMany({
        where: {
            tenantId, bookId, documentType: PAY_RUN_DOCUMENT_TYPE, sourceId: { in: unstamped.map((r) => r.id) }, journal: { bookId, status: 'POSTED' },
        },
        select: { sourceId: true }, take: UNSTAMPED_MAX,
    });
    return { ...owing, id: { notIn: posted.map((e) => e.sourceId) } };
}

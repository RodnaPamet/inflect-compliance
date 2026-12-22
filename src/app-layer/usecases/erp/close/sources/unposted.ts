/**
 * What still waits to reach the ledger in a month (Inflect Business P18.2):
 * draft journals, supplier bills and issued documents without a journal,
 * documents and source events on hold, and closing entries due to be
 * reversed. Any of them can still change the month, so any of them holds the
 * final close.
 */
import type { PrismaTx } from '@/lib/db-context';
import { blockersOf, CLOSE_BLOCKER_REFS, closeReading } from '@/lib/erp/close/readings';
import type { CloseBlocker, CloseSourceReading } from '@/lib/erp/close/contract';
import { dateAsDay } from '@/lib/erp/books';
import type { CloseScope } from '../scope';

export async function readUnpostedInTx(db: PrismaTx, scope: CloseScope): Promise<CloseSourceReading> {
    const { tenantId, bookId } = scope;
    const month = { gte: scope.startsOn, lte: scope.endsOn };
    const page = { orderBy: { id: 'asc' as const }, take: CLOSE_BLOCKER_REFS };
    const drafts = { tenantId, bookId, periodId: scope.periodId, status: 'DRAFT' as const };
    const captured = { tenantId, bookId, status: 'CAPTURED' as const, journalId: null, documentDay: month };
    const approved = { tenantId, bookId, status: 'APPROVED' as const, journalId: null, documentDay: month };
    const issued = { tenantId, bookId, status: 'ISSUED' as const, journalId: null, taxPointDay: month };
    const held = { tenantId, bookId, status: 'HELD' as const, taxPointDay: month };
    const heldSources = { tenantId, bookId, status: 'HELD_FOR_REVIEW' as const, documentDay: month };
    const due = { tenantId, bookId, adjustmentStatus: 'POSTED', reversalJournalId: null, reversesOn: { not: null, lte: scope.endsOn } };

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

    const blockers: CloseBlocker[] = [
        ...blockersOf('DRAFT_JOURNAL', draftRows.map((j) => dateAsDay(j.entryDate)), draftCount),
        ...blockersOf('BILL_NOT_APPROVED', capturedRows.map((b) => b.billNumber), capturedCount),
        ...blockersOf('BILL_NOT_POSTED', approvedRows.map((b) => b.billNumber), approvedCount),
        ...blockersOf('SALE_NOT_POSTED', issuedRows.map((d) => d.documentNumber), issuedCount),
        ...blockersOf('SALE_HELD', heldRows.map((d) => d.holdCode), heldCount),
        ...blockersOf('SOURCE_HELD', heldSourceRows.map((s) => s.holdCode), heldSourceCount),
        ...blockersOf('REVERSAL_DUE', dueRows.map((a) => `${a.periodCode}/${a.adjustmentNo}`), dueCount),
    ];
    const seen = (rows: ReadonlyArray<{ id: string; version?: number }>) => rows.map((r) => [r.id, r.version ?? null]);
    return closeReading('UNPOSTED', true, [], blockers, {
        drafts: seen(draftRows), captured: seen(capturedRows), approved: seen(approvedRows), issued: seen(issuedRows), held: seen(heldRows),
        heldSources: seen(heldSourceRows), due: seen(dueRows),
        counts: [draftCount, capturedCount, approvedCount, issuedCount, heldCount, heldSourceCount, dueCount],
    });
}

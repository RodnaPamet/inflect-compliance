/**
 * The cancellation protocol of a voided invoice or note (ЗДДС чл. 116 ал. 4).
 *
 * Drawing it up records the day and, when there is one, the document issued
 * in its place; naming another later replaces the first, each act audited.
 * The PDF is read from the frozen content of both documents, so it prints the
 * same every time. Nothing is sent: a person gives the customer their copy.
 * It changes no VAT register and no ledger.
 *
 * @module usecases/erp/sales-cancellation
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { cancellationProtocolEnded } from '@/lib/erp/cancellation';
import { ERP_ISSUANCE_ACTIVE } from '@/lib/erp/issuance-brake';
import { renderCancellationPdf } from '@/lib/erp/documents/cancellation-pdf';
import type { DocumentLocale } from '@/lib/erp/documents/format';
import { stockDayOf } from '@/lib/erp/stock';
import { lockErpBook } from './book-lock';
import { assertErpEffectsOpenInTx } from './cutover/authority';
import { assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';
import { checkedDocument, issuancePaused, readDocument, salesAudit, salesDocumentView } from './sales-documents';

/** Draw up the protocol of a voided document, or name another document in its place. */
export async function drawUpErpCancellationProtocol(
    ctx: RequestContext,
    documentId: string,
    input: { expectedVersion: number; replacedByDocumentId: string | null },
    now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', documentId);
    const replacementId = input.replacedByDocumentId;
    if (replacementId !== null && !isErpRecordId(replacementId)) {
        throw badRequest('Name the document issued in place of the voided one, or none.', { reason: 'ERP_FIELD_INVALID', field: 'replacedByDocumentId' });
    }
    const today = stockDayOf(now);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDocument(db, ctx, documentId);
        await lockErpBook(db, d.bookId);
        const fresh = await readDocument(db, ctx, documentId);
        if (fresh.cancelProtocolDay && fresh.replacedByDocumentId === replacementId && fresh.version === input.expectedVersion + 1) {
            return { ...salesDocumentView(fresh), replayed: true };
        }
        if (!ERP_ISSUANCE_ACTIVE) issuancePaused();
        if (fresh.version !== input.expectedVersion) throw erpStaleVersion('sales document', salesDocumentView(fresh));
        if (fresh.status !== 'VOIDED') {
            throw new ConflictError('Only a voided document has a cancellation protocol.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        }
        if (cancellationProtocolEnded(today)) {
            throw new ConflictError('Since 1 July 2028 a credit note replaces the cancellation protocol.', { reason: 'ERP_CANCELLATION_PROTOCOL_ENDED' });
        }
        await assertErpEffectsOpenInTx(db, ctx, { bookId: fresh.bookId, domain: 'SALES', act: 'ISSUE' });
        if (replacementId !== null) {
            const other = await db.erpSalesDocument.findFirst({
                where: {
                    id: replacementId, tenantId: ctx.tenantId, bookId: fresh.bookId, kind: fresh.kind, status: 'ISSUED', number: { gt: fresh.number ?? 0 },
                },
                select: { id: true },
            });
            if (!other) {
                throw new ConflictError('The document in its place is a later issued one of the same kind and company.', { reason: 'ERP_CANCELLATION_REPLACEMENT' });
            }
        }
        const moved = await db.erpSalesDocument.updateMany({
            where: { id: fresh.id, tenantId: ctx.tenantId, status: 'VOIDED', version: fresh.version },
            data: { cancelProtocolDay: dayAsDate(today), replacedByDocumentId: replacementId, version: fresh.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('sales document', salesDocumentView(fresh));
        await logEvent(db, ctx, {
            action: 'ERP_CANCELLATION_PROTOCOL_DRAWN_UP', entityType: 'ErpSalesDocument', entityId: fresh.id,
            detailsJson: salesAudit('erp_cancellation_protocol_drawn_up', {
                bookId: fresh.bookId, documentNumber: fresh.documentNumber, replacedByDocumentId: replacementId, previouslyReplacedBy: fresh.replacedByDocumentId,
            }),
        });
        return { ...salesDocumentView(await readDocument(db, ctx, documentId)), replayed: false };
    });
}

/** The protocol as a PDF, one text for both sides, from the frozen content of the documents it names. */
export async function printErpCancellationProtocol(ctx: RequestContext, documentId: string, locale: DocumentLocale) {
    const d = await checkedDocument(ctx, documentId);
    const held = await runInTenantContext(ctx, async (db) => {
        const row = await readDocument(db, ctx, documentId);
        if (!row.cancelProtocolDay || !row.voidCode) {
            throw new ConflictError('This document has no cancellation protocol.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        }
        return { protocolDay: dateAsDay(row.cancelProtocolDay), voidCode: row.voidCode, replacedByDocumentId: row.replacedByDocumentId };
    });
    const replacement = held.replacedByDocumentId ? await checkedDocument(ctx, held.replacedByDocumentId) : null;
    const bytes = await renderCancellationPdf({
        cancelled: d.content, replacement: replacement?.content ?? null, voidCode: held.voidCode, protocolDay: held.protocolDay,
        contentHash: d.contentHash, rehearsal: d.rehearsal, locale,
    });
    return { bytes, fileName: `cancellation-protocol-${d.documentNumber}-${locale}.pdf` };
}

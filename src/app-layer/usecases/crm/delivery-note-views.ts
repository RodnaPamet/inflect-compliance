/**
 * How a stored delivery note reads in a list (Inflect Business P10.3): its
 * number, the delivery and order it belongs to, the template version and
 * language it was issued in, its content hash and the SHA-256 of its bytes.
 * Shared by the order's page (`orders.ts`) and fulfilment
 * (`delivery-notes.ts`); the address and the field values are not listed,
 * they are on the document.
 */
import type { CrmQuoteDocumentLocale, Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { deliveryNoteRef } from '@/lib/crm/delivery-note/content';

/** The notes an order's page lists, oldest first. */
export const CRM_ORDER_DELIVERY_NOTES_SHOWN = 100;

export const deliveryNoteSelect = {
    id: true,
    noteNumber: true,
    orderId: true,
    movementId: true,
    templateId: true,
    templateVersionId: true,
    locale: true,
    deliveredAt: true,
    contentHash: true,
    sha256: true,
    sizeBytes: true,
    issuedByUserId: true,
    issuedAt: true,
    template: { select: { templateLabel: true } },
    templateVersion: { select: { versionNumber: true } },
} as const;

export type DeliveryNoteRow = Prisma.CrmDeliveryNoteGetPayload<{ select: typeof deliveryNoteSelect }>;

export interface CrmDeliveryNoteView {
    id: string;
    noteNumber: number;
    /** `DN-0001`. */
    noteReference: string;
    orderId: string;
    movementId: string;
    templateId: string;
    templateLabel: string;
    templateVersionId: string;
    templateVersionNumber: number;
    locale: 'en' | 'bg';
    /** The delivery date: the movement's own. */
    deliveredAt: Date;
    contentHash: string;
    /** SHA-256 of the stored PDF. */
    sha256: string;
    sizeBytes: number;
    issuedByUserId: string;
    issuedAt: Date;
}

export const NOTE_LOCALE: Record<CrmQuoteDocumentLocale, 'en' | 'bg'> = { EN: 'en', BG: 'bg' };

export function toDeliveryNoteView(row: DeliveryNoteRow): CrmDeliveryNoteView {
    return {
        id: row.id,
        noteNumber: row.noteNumber,
        noteReference: deliveryNoteRef(row.noteNumber),
        orderId: row.orderId,
        movementId: row.movementId,
        templateId: row.templateId,
        templateLabel: row.template.templateLabel,
        templateVersionId: row.templateVersionId,
        templateVersionNumber: row.templateVersion.versionNumber,
        locale: NOTE_LOCALE[row.locale],
        deliveredAt: row.deliveredAt,
        contentHash: row.contentHash,
        sha256: row.sha256,
        sizeBytes: row.sizeBytes,
        issuedByUserId: row.issuedByUserId,
        issuedAt: row.issuedAt,
    };
}

/** An order's delivery notes, oldest first. */
export async function readOrderDeliveryNotesInTx(db: PrismaTx, tenantId: string, orderId: string): Promise<CrmDeliveryNoteView[]> {
    const rows = await db.crmDeliveryNote.findMany({
        where: { tenantId, orderId },
        orderBy: { noteNumber: 'asc' },
        take: CRM_ORDER_DELIVERY_NOTES_SHOWN,
        select: deliveryNoteSelect,
    });
    return rows.map(toDeliveryNoteView);
}

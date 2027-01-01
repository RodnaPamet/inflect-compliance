/**
 * An invoice ERP issued for an entry that could not take it, and how finance
 * may settle it. Pure and client-safe: the usecase refuses by these rules and
 * the finance sheet offers what they allow.
 *
 * ERP_INVOICE_STANDS makes ERP's invoice the entry's own: at once on an entry
 * whose attempts all ended without an invoice, through a review on one already
 * handed off or linked. It needs the entry's own figures. It is refused while an
 * attempt's outcome is unknown (the book may hold an invoice) and beside an
 * invoice a connection issued, which stays. It is refused too while CRM is held
 * after a restore: the book may hold this entry's invoice from a lost attempt,
 * and only an entry not linked yet can record that one again. LINKED_INVOICE_STANDS keeps the
 * invoice the entry already has; somebody voids ERP's in ERP. OTHER takes
 * finance's written reason and only lifts the block. Nothing is needed when ERP
 * voids its invoice: that settles it by itself.
 */
import type { CrmInvoiceIntentStatus } from '@prisma/client';

export const CRM_ERP_NOTICE_SETTLE_CODES = ['ERP_INVOICE_STANDS', 'LINKED_INVOICE_STANDS', 'OTHER'] as const;
export type CrmErpNoticeSettleCode = (typeof CRM_ERP_NOTICE_SETTLE_CODES)[number];
/** Recorded, never chosen: ERP voided the invoice. */
export const CRM_ERP_NOTICE_VOIDED = 'ERP_VOIDED';

export interface ErpNoticeFacts {
    intentStatus: CrmInvoiceIntentStatus;
    /** Its currency and gross are the entry's. */
    sameFigures: boolean;
    /** An attempt is being sent, or its outcome is unknown. */
    attemptOpen: boolean;
    /** Where the entry's effective reference came from, or null when it has none. */
    effectiveSource: string | null;
    /** CRM's outbound work is held after a database restore. */
    restoreHeld: boolean;
}

export type CrmErpNoticeRefusal = 'REVIEW_OPEN' | 'RESTORE_HELD' | 'FIGURES_DIFFER' | 'ATTEMPT_OPEN' | 'BOOK_INVOICE_ISSUED' | 'NO_OTHER_INVOICE';

/** Why finance may not settle it that way now, or null. */
export function erpNoticeRefusal(code: CrmErpNoticeSettleCode, facts: ErpNoticeFacts): CrmErpNoticeRefusal | null {
    if (code === 'OTHER') return null;
    if (facts.intentStatus === 'IN_REVIEW') return 'REVIEW_OPEN';
    if (code === 'LINKED_INVOICE_STANDS') {
        return facts.intentStatus === 'LINKED' && facts.effectiveSource !== null ? null : 'NO_OTHER_INVOICE';
    }
    if (facts.restoreHeld) return 'RESTORE_HELD';
    if (!facts.sameFigures) return 'FIGURES_DIFFER';
    if (facts.attemptOpen) return 'ATTEMPT_OPEN';
    return facts.effectiveSource === 'PROVIDER' ? 'BOOK_INVOICE_ISSUED' : null;
}

/** The codes finance may choose now, in the order the sheet lists them. */
export function erpNoticeOptions(facts: ErpNoticeFacts): CrmErpNoticeSettleCode[] {
    return CRM_ERP_NOTICE_SETTLE_CODES.filter((code) => erpNoticeRefusal(code, facts) === null);
}

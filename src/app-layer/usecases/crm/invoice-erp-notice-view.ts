/**
 * Reading the invoices ERP issued for an entry that could not take them, and
 * the one question every path to another invoice asks first: is one of them
 * still unsettled? The writers are `invoice-issued.ts` (ERP's answer, and its
 * void) and `invoice-erp-notices.ts` (finance settles).
 */
import type { CrmInvoiceIntentStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import {
    CRM_ERP_NOTICE_SETTLE_CODES,
    CRM_ERP_NOTICE_VOIDED,
    erpNoticeOptions,
    type CrmErpNoticeSettleCode,
    type ErpNoticeFacts,
} from '@/lib/crm/invoice-erp-notice';

/** How many an entry's detail lists. */
export const CRM_INVOICE_ERP_NOTICES_SHOWN = 50;

/** An invoice ERP issued for the entry while the entry could not take it. */
export interface CrmInvoiceErpNoticeView {
    id: string;
    documentNumber: string;
    /** The day ERP's invoice carries (`YYYY-MM-DD`). */
    issueDay: string;
    /** Finance's alone: null for anybody else, as every amount of an issued invoice is. */
    currency: string | null;
    grossMinor: number | null;
    sameFigures: boolean | null;
    receivedAt: Date;
    /** The entry's status when ERP's answer came. */
    intentStatus: string;
    /** Null while it is unsettled, and blocks another invoice. */
    settleCode: CrmErpNoticeSettleCode | typeof CRM_ERP_NOTICE_VOIDED | null;
    settledAt: Date | null;
    /** Null when ERP voided it. */
    settledByUserId: string | null;
    note: string | null;
    /** How finance may settle it now; empty for anybody else and once settled. */
    options: CrmErpNoticeSettleCode[];
}

export const erpNoticeSelect = {
    id: true,
    intentId: true,
    issuerDocumentId: true,
    issuerBookId: true,
    documentNumber: true,
    issueDay: true,
    currency: true,
    grossMinor: true,
    contentDigest: true,
    intentStatus: true,
    receivedAt: true,
    settleCode: true,
    settledAt: true,
    settledByUserId: true,
    settleNote: true,
    settleCommandId: true,
    settleCommandFingerprint: true,
} as const;

export type ErpNoticeRow = Prisma.CrmInvoiceErpNoticeGetPayload<{ select: typeof erpNoticeSelect }>;

/** What the settling rules ask of the entry now. */
export function erpNoticeFacts(
    notice: Pick<ErpNoticeRow, 'currency' | 'grossMinor'>,
    intent: { status: CrmInvoiceIntentStatus; currency: string; grossMinor: number },
    attemptOpen: boolean,
    effectiveSource: string | null,
    restoreHeld: boolean,
): ErpNoticeFacts {
    return {
        intentStatus: intent.status,
        sameFigures: notice.currency === intent.currency && notice.grossMinor === intent.grossMinor,
        attemptOpen,
        effectiveSource,
        restoreHeld,
    };
}

function settleCodeOf(value: string | null): CrmInvoiceErpNoticeView['settleCode'] {
    return value === CRM_ERP_NOTICE_VOIDED ? value : CRM_ERP_NOTICE_SETTLE_CODES.find((c) => c === value) ?? null;
}

export function toErpNoticeView(row: ErpNoticeRow, facts: ErpNoticeFacts, finance: boolean): CrmInvoiceErpNoticeView {
    return {
        id: row.id,
        documentNumber: row.documentNumber,
        issueDay: row.issueDay,
        currency: finance ? row.currency : null,
        grossMinor: finance ? row.grossMinor : null,
        sameFigures: finance ? facts.sameFigures : null,
        receivedAt: row.receivedAt,
        intentStatus: row.intentStatus,
        settleCode: settleCodeOf(row.settleCode),
        settledAt: row.settledAt,
        settledByUserId: row.settledByUserId,
        note: finance ? row.settleNote : null,
        options: finance && row.settledAt === null ? erpNoticeOptions(facts) : [],
    };
}

/**
 * Refuse a step that could lead to another invoice for the entry while one ERP
 * issued is unsettled. Ask it under the entry's row lock: ERP's answer is
 * recorded under the same one. The database refuses the same (trigger).
 */
export async function assertNoOpenErpInvoice(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<void> {
    const open = await db.crmInvoiceErpNotice.findFirst({
        where: { tenantId: ctx.tenantId, intentId, settledAt: null },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, documentNumber: true, issueDay: true },
    });
    if (!open) return;
    throw new ConflictError('ERP also issued an invoice for this entry. Settle it first: open the entry and choose which invoice stands.', {
        reason: 'CRM_INVOICE_ERP_ALSO_ISSUED',
        erpInvoice: open,
    });
}

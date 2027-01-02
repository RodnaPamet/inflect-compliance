/**
 * Request schemas for ERP sales issuance (Inflect Business P16.1). Strict: a
 * `tenantId`, `number`, `status`, `taxPointDay` on an invoice, `contentHash`
 * or `fiscalTreatment` in a body is a 400, never ignored. The number, the
 * tax point of an invoice and the fiscal treatment are ERP's to decide.
 */
import { z } from 'zod';
import { ERP_VAT_GROUNDS } from '@/lib/erp/pricing';
import { DOCUMENT_LOCALES } from '@/lib/erp/documents/format';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const commandId = z.string().min(8).max(200);
/** A line states what the VAT Act lists (ЗДДС чл. 114 ал. 1): how much, of what unit, at what price and, with no VAT, why. */
export const ErpSaleLineBody = z
    .object({
        label: z.string().min(1).max(200),
        netMinor: z.number().int(),
        vatRateBp: z.number().int(),
        quantity: z.string().min(1).max(20),
        unit: z.string().min(1).max(20),
        unitPrice: z.string().min(1).max(24),
        discountBp: z.number().int().min(0).max(10000).optional(),
        ground: z.enum(ERP_VAT_GROUNDS).optional(),
    })
    .strict();
const channel = z.enum(['BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER', 'CASH', 'CARD', 'COURIER_CASH', 'NOT_CLASSIFIED']);

/** On an invoice in another currency than lev or euro: its units per euro, and the day of that rate. */
const rateFields = {
    eurRate: z.string().max(20).nullable().optional(),
    eurRateDay: day.nullable().optional(),
    eurRateSource: z.enum(['ECB', 'TYPED']).nullable().optional(),
};

export const ErpSalesInvoiceBody = z
    .object({
        commandId,
        routedSourceId: z.string().max(64),
        lines: z.array(ErpSaleLineBody).min(1).max(200),
        customerId: z.string().max(64),
        crmAccountId: z.string().max(64).nullable().optional(),
        issueDay: day,
        dueDay: day,
        paymentChannel: channel,
        outletRef: z.string().max(60).nullable().optional(),
        advance: z.boolean().optional(),
        payToIban: z.string().max(40).nullable().optional(),
        ...rateFields,
    })
    .strict();

/** An invoice written here: its sale is routed and its document issued in one step. */
export const ErpWrittenInvoiceBody = z
    .object({
        commandId,
        bookId: z.string().max(64),
        customerId: z.string().max(64),
        lines: z.array(ErpSaleLineBody).min(1).max(200),
        taxPointDay: day,
        issueDay: day,
        dueDay: day,
        paymentChannel: channel,
        advance: z.boolean().optional(),
        payToIban: z.string().max(40).nullable().optional(),
        currency: z.string().length(3).optional(),
        ...rateFields,
    })
    .strict();

/** The PDF of a document, in Bulgarian unless asked otherwise. */
export const ErpDocumentPdfQuery = z.object({ lang: z.enum(DOCUMENT_LOCALES).default('bg') }).strict();

export const ErpSalesNoteBody = z
    .object({
        commandId,
        kind: z.enum(['DEBIT_NOTE', 'CREDIT_NOTE']),
        lines: z.array(ErpSaleLineBody).min(1).max(200),
        noteReason: z.enum(['PRICE_CHANGE', 'RETURN', 'DISCOUNT', 'CANCELLATION', 'ERROR_CORRECTION']),
        taxPointDay: day,
        issueDay: day,
        dueDay: day.nullable().optional(),
        paymentChannel: channel,
        outletRef: z.string().max(60).nullable().optional(),
    })
    .strict();

export const ErpSalesVoidBody = z
    .object({ expectedVersion: version, voidCode: z.enum(['ISSUED_IN_ERROR', 'DUPLICATE', 'NOT_DELIVERED']) })
    .strict();

/** A voided document's cancellation protocol: the document issued in its place, or null for none. */
export const ErpCancellationProtocolBody = z
    .object({ expectedVersion: version, replacedByDocumentId: z.string().min(1).max(64).nullable() })
    .strict();

export const ErpSalesDocumentListQuery = z
    .object({
        bookId: z.string().max(64).optional(),
        status: z.enum(['HELD', 'ISSUED', 'VOIDED']).optional(),
        kind: z.enum(['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();

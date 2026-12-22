/**
 * Request schemas for ERP sales issuance (Inflect Business P16.1). Strict: a
 * `tenantId`, `number`, `status`, `taxPointDay` on an invoice, `contentHash`
 * or `fiscalTreatment` in a body is a 400, never ignored. The number, the
 * tax point of an invoice and the fiscal treatment are ERP's to decide.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const commandId = z.string().min(8).max(200);
const line = z
    .object({ label: z.string().max(200), netMinor: z.number().int(), vatRateBp: z.number().int() })
    .strict();
const channel = z.enum(['BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER', 'CASH', 'CARD', 'COURIER_CASH', 'NOT_CLASSIFIED']);

export const ErpSalesInvoiceBody = z
    .object({
        commandId,
        routedSourceId: z.string().max(64),
        lines: z.array(line).min(1).max(200),
        customerId: z.string().max(64),
        crmAccountId: z.string().max(64).nullable().optional(),
        issueDay: day,
        dueDay: day,
        paymentChannel: channel,
        outletRef: z.string().max(60).nullable().optional(),
        advance: z.boolean().optional(),
    })
    .strict();

export const ErpSalesNoteBody = z
    .object({
        commandId,
        kind: z.enum(['DEBIT_NOTE', 'CREDIT_NOTE']),
        lines: z.array(line).min(1).max(200),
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

export const ErpSalesDocumentListQuery = z
    .object({
        bookId: z.string().max(64).optional(),
        status: z.enum(['HELD', 'ISSUED', 'VOIDED']).optional(),
        kind: z.enum(['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();

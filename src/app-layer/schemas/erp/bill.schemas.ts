/**
 * Request schemas for ERP supplier bills (Inflect Business P16.2). Strict:
 * a `status`, `reviewFlags`, `payeeIbanHash`, `ocrProvider` or `tenantId` in
 * a body is a 400, never ignored. The capture is multipart: a `file` and the
 * text fields of `ErpSupplierBillCaptureFields`, each once.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const amount = z.string().max(20);

export const ERP_BILL_UPLOAD_MAX_BYTES = 11 * 1024 * 1024;

export const ErpSupplierBillCaptureFields = z
    .object({
        bookId: z.string().max(64),
        supplierId: z.string().max(64),
        commandId: z.string().min(8).max(200),
    })
    .strict();

export const ErpSupplierBillApproveBody = z
    .object({
        expectedVersion: version,
        billNumber: z.string().max(60),
        documentDay: day,
        dueDay: day,
        currency: z.string().length(3),
        /** On a bill in another currency than lev or euro: its units per euro, and the day of that rate. */
        eurRate: z.string().max(20).nullable().optional(),
        eurRateDay: day.nullable().optional(),
        eurRateSource: z.enum(['ECB', 'TYPED']).nullable().optional(),
        lines: z.array(z.object({ vatRateBp: z.number().int(), net: amount }).strict()).min(1).max(50),
        total: amount,
        iban: z.string().max(60).nullable(),
        expenseAccountCode: z.string().max(30),
        acknowledgedFlags: z.array(z.string().max(40)).max(10),
    })
    .strict();

export const ErpSupplierBillRejectBody = z
    .object({
        expectedVersion: version,
        rejectCode: z.enum(['DUPLICATE', 'NOT_OURS', 'ILLEGIBLE', 'WRONG_SUPPLIER', 'OTHER']),
    })
    .strict();

export const ErpSupplierBillListQuery = z
    .object({
        bookId: z.string().max(64).optional(),
        supplierId: z.string().max(64).optional(),
        status: z.enum(['CAPTURED', 'APPROVED', 'REJECTED']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(64).optional(),
    })
    .strict();

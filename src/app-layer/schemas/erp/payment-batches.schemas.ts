/**
 * Request schemas for payment batches and what they may pay (Inflect Business
 * P21.2). Strict: anything not named here is a 400, never ignored.
 */
import { z } from 'zod';
import { ERP_BATCH_CANCEL_CODES, ERP_BATCH_KINDS, ERP_BATCH_LINES_MAX, ERP_BATCH_RETURN_CODES, ERP_BATCH_STATUSES } from '@/lib/erp/payments';

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const limit = z.coerce.number().int().min(1).max(200);

/** An amount is decimal text, never a JSON number. */
const ErpPaymentLine = z
    .object({
        openItemId: id.optional(),
        obligationId: id.optional(),
        payeeId: id,
        amount: z.string().min(1).max(20),
        remittance: z.string().min(1).max(500),
        retryOfInstructionId: id.optional(),
    })
    .strict();
const lines = z.array(ErpPaymentLine).min(1).max(ERP_BATCH_LINES_MAX);

export const ErpPaymentBatchBody = z
    .object({ batchKind: z.enum(ERP_BATCH_KINDS), bankAccountId: id, executionDay: day, lines, commandId: z.string().min(8).max(200) })
    .strict();

export const ErpPaymentBatchesQuery = z
    .object({ status: z.enum(ERP_BATCH_STATUSES).optional(), kind: z.enum(ERP_BATCH_KINDS).optional(), bankAccountId: id.optional(), limit: limit.optional(), cursor: id.optional() })
    .strict();

export const ErpPaymentBatchEditBody = z.object({ expectedVersion: version, executionDay: day.optional(), lines }).strict();

export const ErpPaymentBatchSubmitBody = z.object({ expectedVersion: version, approverUserId: id.optional() }).strict();

export const ErpPaymentBatchDecisionBody = z
    .object({
        expectedVersion: version,
        decision: z.enum(['APPROVE', 'RETURN']),
        contentHash: z.string().regex(/^[0-9a-f]{64}$/),
        returnCode: z.enum(ERP_BATCH_RETURN_CODES).optional(),
    })
    .strict();

export const ErpPaymentBatchCancelBody = z.object({ expectedVersion: version, cancelCode: z.enum(ERP_BATCH_CANCEL_CODES) }).strict();

export const ErpPayableItemsQuery = z
    .object({ currency: z.string().regex(/^[A-Z]{3}$/), kind: z.enum(ERP_BATCH_KINDS), limit: limit.optional(), cursor: id.optional() })
    .strict();

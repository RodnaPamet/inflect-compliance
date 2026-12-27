/**
 * Request schemas for cash boxes, cash vouchers, drawer counts and the cash
 * forecast (Inflect Business P21). Strict: anything not named here is a 400,
 * never ignored. Money is positive decimal text.
 */
import { z } from 'zod';
import {
    ERP_CASH_COUNT_STATUSES, ERP_CASH_DENOMINATIONS_MAX, ERP_CASH_PIECES_MAX, ERP_CASH_VARIANCE_CODES, ERP_CASH_VOUCHER_KINDS, ERP_CASH_VOUCHER_REJECT_CODES,
    ERP_CASH_VOUCHER_STATUSES,
} from '@/lib/erp/cash';
import { ERP_FORECAST_DAYS_MAX } from '@/lib/erp/cash-forecast';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const amount = z.string().min(1).max(24);
const page = { limit: z.coerce.number().int().min(1).max(100).optional(), cursor: id.optional() };

export const ErpCashBoxesQuery = z.object({ includeClosed: z.enum(['true', 'false']).transform((v) => v === 'true').optional() }).strict();

export const ErpCashBoxBody = z
    .object({ boxLabel: z.string().min(1).max(80), currency: z.string().length(3), ledgerAccountId: id, custodianUserId: id })
    .strict();

export const ErpCashBoxCustodianBody = z.object({ expectedVersion: version, custodianUserId: id }).strict();

export const ErpCashBoxCloseBody = z.object({ expectedVersion: version }).strict();

export const ErpCashVouchersQuery = z.object({ cashBoxId: id.optional(), status: z.enum(ERP_CASH_VOUCHER_STATUSES).optional(), ...page }).strict();

export const ErpCashVoucherBody = z
    .object({
        commandId,
        cashBoxId: id,
        kind: z.enum(ERP_CASH_VOUCHER_KINDS),
        amount,
        day,
        counterAccountId: id,
        memo: z.string().min(1).max(500),
        documentRef: z.string().min(1).max(60).optional(),
        fiscalReceiptRef: z.string().min(1).max(60).optional(),
    })
    .strict();

export const ErpCashVoucherDecisionBody = z.discriminatedUnion('decision', [
    z.object({ decision: z.literal('APPROVE'), expectedVersion: version }).strict(),
    z.object({ decision: z.literal('REJECT'), expectedVersion: version, rejectCode: z.enum(ERP_CASH_VOUCHER_REJECT_CODES) }).strict(),
]);

export const ErpCashCountsQuery = z.object({ cashBoxId: id.optional(), status: z.enum(ERP_CASH_COUNT_STATUSES).optional(), ...page }).strict();

export const ErpCashCountBody = z
    .object({
        commandId,
        cashBoxId: id,
        countDay: day,
        denominations: z
            .array(z.object({ value: amount, pieces: z.number().int().min(0).max(ERP_CASH_PIECES_MAX) }).strict())
            .min(1)
            .max(ERP_CASH_DENOMINATIONS_MAX),
        note: z.string().max(1000).optional(),
    })
    .strict();

export const ErpCashCountReviewBody = z
    .object({
        expectedVersion: version,
        decision: z.enum(['ACCEPT', 'RECOUNT']),
        varianceCode: z.enum(ERP_CASH_VARIANCE_CODES).optional(),
        varianceAccountId: id.optional(),
    })
    .strict();

export const ErpCashForecastQuery = z
    .object({ asOf: day.optional(), days: z.coerce.number().int().min(1).max(ERP_FORECAST_DAYS_MAX).optional() })
    .strict();

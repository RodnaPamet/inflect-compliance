/**
 * Request schemas for a month's close (Inflect Business P18.2). Strict: a
 * `tenantId`, a status or a person in a body is a 400, never ignored. Amounts
 * and rates are decimal text; reasons are codes from closed lists.
 */
import { z } from 'zod';
import {
    ERP_CLOSE_ADJUSTMENT_KINDS, ERP_CLOSE_PENDING_CODES, ERP_REOPENING_CODES,
} from '@/lib/erp/close/codes';
import { ERP_EXTERNAL_CLOSE_SOURCES } from '@/lib/erp/close/contract';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const code = z.string().min(1).max(40);
const ref = z.string().min(1).max(120);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const amount = z.string().min(1).max(24);
const limit = z.coerce.number().int().min(1).max(200).optional();
const decision = z.enum(['APPROVE', 'REJECT']);

export const ErpCloseVersionBody = z.object({ expectedVersion: version }).strict();
export const ErpCloseListQuery = z.object({ periodCode: periodCode.optional(), limit }).strict();
export const ErpCloseLimitQuery = z.object({ limit }).strict();

/** `expectedRevision` is the setting read: 0 while nobody has set one. */
export const ErpCloseApproverSettingBody = z.object({ secondApprover: z.boolean(), expectedRevision: z.number().int().min(0) }).strict();

export const ErpCloseStartBody = z.object({ periodCode, assigneeUserId: id.optional(), commandId }).strict();

export const ErpCloseImportListQuery = z.object({ periodCode: periodCode.optional(), sourceCode: z.enum(ERP_EXTERNAL_CLOSE_SOURCES).optional(), limit }).strict();
export const ErpCloseImportBody = z
    .object({
        periodCode,
        sourceCode: z.enum(ERP_EXTERNAL_CLOSE_SOURCES),
        asOfDay: day,
        balances: z.array(z.object({ accountCode: code, balance: amount }).strict()).min(1).max(100),
        pending: z.array(z.object({ pendingCode: z.enum(ERP_CLOSE_PENDING_CODES), reference: ref }).strict()).max(200),
        evidenceReference: ref,
        evidenceSha256: sha256.optional(),
        commandId,
    })
    .strict();

/** An approval, or a rejection with its code; the usecase checks the code against its own list. */
export const ErpCloseDecisionBody = z.object({ decision, rejectionCode: code.optional(), expectedVersion: version }).strict();

export const ErpCloseAdjustmentBody = z
    .object({
        adjustmentKind: z.enum(ERP_CLOSE_ADJUSTMENT_KINDS),
        lines: z
            .array(
                z
                    .object({ accountCode: code, side: z.enum(['DEBIT', 'CREDIT']), amount, costCenter: code.optional(), project: code.optional(), department: code.optional() })
                    .strict(),
            )
            .min(2)
            .max(200)
            .optional(),
        reversesOn: day.optional(),
        remeasurement: z
            .object({
                rates: z.array(z.object({ currency: z.string().regex(/^[A-Z]{3}$/), rate: amount }).strict()).max(50),
                valuation: z.object({ receivable: code.optional(), payable: code.optional(), bank: code.optional() }).strict(),
                gain: code,
                loss: code,
            })
            .strict()
            .optional(),
        resultAccountCode: code.optional(),
        evidenceReference: ref,
        commandId,
    })
    .strict();

export const ErpCloseReversalsBody = z.object({ periodCode }).strict();

export const ErpPeriodReopeningBody = z
    .object({ periodCode, periodVersion: version, requestCode: z.enum(ERP_REOPENING_CODES), evidenceReference: ref, commandId })
    .strict();

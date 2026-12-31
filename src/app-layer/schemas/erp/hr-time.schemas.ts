/**
 * Request schemas for ERP's shifts and approved months (Inflect Business
 * P22.3). Strict: a `tenantId`, a status, an approver or an overtime figure
 * in a body is a 400, never ignored.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const commandId = z.string().min(8).max(200);
const pageLimit = z.coerce.number().int().min(1).max(100);

export const ErpShiftListQuery = z
    .object({
        from: day.optional(),
        to: day.optional(),
        employmentId: id.optional(),
        kind: z.enum(['PLANNED', 'WORKED']).optional(),
        status: z.enum(['RECORDED', 'APPROVED', 'VOIDED']).optional(),
        cursor: id.optional(),
        limit: pageLimit.optional(),
    })
    .strict();

export const ErpShiftRecordBody = z
    .object({
        employmentId: id,
        shiftKind: z.enum(['PLANNED', 'WORKED']),
        workedOn: day,
        /** Minutes from local midnight of `workedOn`. */
        startMinute: z.number().int().min(0).max(1439),
        /** From the same midnight: past 1440 is the next day. */
        endMinute: z.number().int().min(1).max(2879),
        breakMinutes: z.number().int().min(0).max(1439),
        /** The planned shift this worked one confirms with corrected times. */
        plannedShiftId: id.optional(),
        commandId,
    })
    .strict();

export const ErpShiftPlanBody = z.object({ employmentId: id, from: day, to: day, commandId }).strict();

export const ErpShiftApprovalsBody = z.object({ shiftIds: z.array(id).min(1).max(100) }).strict();

export const ErpShiftConfirmationsBody = z.object({ shiftIds: z.array(id).min(1).max(100) }).strict();

export const ErpShiftVoidBody = z.object({ expectedVersion: version }).strict();

export const ErpTimeMonthListQuery = z.object({ bookId: id.optional(), limit: pageLimit.optional() }).strict();

export const ErpTimeMonthQuery = z
    .object({
        bookId: id.optional(),
        /** An earlier approval as it was written. */
        revision: z.coerce.number().int().min(1).optional(),
    })
    .strict();

export const ErpTimeMonthApprovalBody = z
    .object({
        bookId: id.optional(),
        /** The revision the preview showed: 0 before the first approval. */
        expectedRevision: z.number().int().min(0),
        contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict();

export const ErpTimeMonthReopenBody = z
    .object({
        bookId: id.optional(),
        expectedVersion: version,
        reopenCause: z.enum(['LATE_TIME_ENTRY', 'LATE_ABSENCE', 'WRONG_SCHEDULE', 'PAYROLL_QUERY']),
    })
    .strict();

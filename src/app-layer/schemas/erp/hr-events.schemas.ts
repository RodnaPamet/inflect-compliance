/**
 * Request schemas for ERP's Employment Register (Inflect Business P22.2).
 * Strict: a `tenantId`, a `status`, a deadline or a preparer in a body is a
 * 400, never ignored. What a day, a reference or a code must be is the
 * usecase's to say, by field.
 */
import { z } from 'zod';
import { SUBMISSION_CANCEL_CODES, SUBMISSION_REFUSAL_CODES } from '@/lib/erp/hr/submissions';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reference = z.string().min(1).max(200);
const expectedVersion = z.number().int().min(1);

export const HrEventListQuery = z
    .object({
        kind: z.enum(['HIRE', 'AMENDMENT', 'TERMINATION']).optional(),
        status: z.enum(['OPEN', 'REGISTERED', 'CANCELLED']).optional(),
        deadline: z.enum(['LATE', 'DUE_SOON']).optional(),
        cursor: z.string().max(64).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strict();

export const HrEmptyBody = z.object({}).strict();
export const HrVersionBody = z.object({ expectedVersion }).strict();
export const HrPrescriptionBody = z.object({ prescriptionNumber: reference, prescriptionOn: day, expectedVersion }).strict();

const namePart = z.string().max(200);
const serviceTime = z.string().max(6).nullable();
/** An empty body prepares a record the way it always did. */
export const HrPrepareBody = z
    .object({
        names: z.object({ first: namePart, middle: namePart.nullable(), family: namePart }).strict().nullable(),
        garnishment: z.boolean().nullable(),
        end: z
            .object({
                reasonCode: z.string().max(3).nullable(),
                usedLeaveDays: z.number().int().nullable(),
                serviceTime,
                otherTime: serviceTime,
                compensation222On: day.nullable(),
                compensation106On: day.nullable(),
            })
            .strict()
            .partial()
            .nullable(),
        because: z.object({ kind: z.enum(['GARNISHMENT_RECEIVED', 'GARNISHMENT_LIFTED', 'COMPENSATION_PAID', 'COURT_DECISION']), on: day }).strict(),
    })
    .strict()
    .partial();
export const HrEscalationBody = z.object({ escalationReference: reference, expectedVersion }).strict();

const protocol = { protocolReference: reference, protocolOn: day, protocolSha256: z.string().max(80) };

export const HrSubmissionStepBody = z.discriminatedUnion('step', [
    z.object({ step: z.literal('VALIDATE'), expectedVersion }).strict(),
    z.object({ step: z.literal('HAND_OFF'), authorityId: z.string().min(1).max(64), recordsLostEffectId: z.string().min(1).max(64).optional(), expectedVersion }).strict(),
    z.object({ step: z.literal('RECEIPT'), portalReference: reference, receivedOn: day, expectedVersion }).strict(),
    z.object({ step: z.literal('AWAIT_EVIDENCE'), expectedVersion }).strict(),
    z.object({ step: z.literal('UNKNOWN'), expectedVersion }).strict(),
    z.object({ step: z.literal('ACCEPTED'), ...protocol, registeredStartOn: day.optional(), expectedVersion }).strict(),
    z.object({
        step: z.literal('REJECTED'), ...protocol, outcomeCode: z.enum(SUBMISSION_REFUSAL_CODES), registerRefusalText: z.string().max(2000).optional(), expectedVersion,
    }).strict(),
    z.object({ step: z.literal('EMPLOYEE_COPY'), employeeCopyOn: day, expectedVersion }).strict(),
    z.object({ step: z.literal('CANCEL'), outcomeCode: z.enum(SUBMISSION_CANCEL_CODES), expectedVersion }).strict(),
]);

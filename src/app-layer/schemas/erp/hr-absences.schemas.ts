/**
 * Request schemas for absences, leave and team availability (Inflect Business
 * P22.3). Strict: a field nobody asked for is a 400, never ignored, so asking
 * a list for one kind of absence is refused rather than answered in part.
 */
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const certificate = z.string().max(200).nullable().optional();
const note = z.string().max(4000).nullable().optional();

export const ErpAbsenceListQuery = z
    .object({
        from: day.optional(),
        to: day.optional(),
        employmentId: z.string().max(40).optional(),
        status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
        cursor: z.string().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strict();

export const ErpAbsenceRecordBody = z
    .object({
        employmentId: z.string().max(40),
        absenceKind: z.enum(['PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS']),
        startsOn: day,
        endsOn: day,
        commandId,
        medicalCertificateRef: certificate,
        medicalNote: note,
    })
    .strict();

/** Sickness is not something a person asks for: HR records it from the certificate. */
export const ErpMyLeaveRequestBody = z
    .object({ absenceKind: z.enum(['PAID_LEAVE', 'UNPAID_LEAVE']), startsOn: day, endsOn: day, commandId })
    .strict();

export const ErpAbsenceDecisionBody = z.object({ approve: z.boolean(), expectedVersion: version }).strict();
export const ErpAbsenceCancelBody = z.object({ expectedVersion: version }).strict();
/** A field left out keeps what is stored; null clears it. */
export const ErpAbsenceMedicalBody = z.object({ medicalCertificateRef: certificate, medicalNote: note, expectedVersion: version }).strict();
export const ErpLeaveOpeningBody = z.object({ openingDays: z.number().int().min(0).max(365), asOf: day }).strict();
export const ErpAvailabilityQuery = z.object({ from: day, to: day }).strict();

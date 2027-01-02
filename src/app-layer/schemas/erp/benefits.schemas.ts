/**
 * Request schemas for sick notes, benefit applications and certificates to
 * НОИ (Inflect Business P24.2). Strict: a due day, a status, a preparer or an
 * approver in a body is a 400, never ignored. What ERP does not certify is let
 * through here by name, so the usecase can say why it refuses it.
 */
import { z } from 'zod';
import {
    APPLICATION_FORMS, CERTIFICATE_DISCARD_CODES, CERTIFICATE_STATUSES, MANDATE_REVOCATION_CODES, REFUSED_FORMS, REFUSED_SICK_REASONS, SICK_REASONS, WITHDRAWAL_CODES,
    type ApplicationForm, type SickReason,
} from '@/lib/erp/benefits/contract';
import { CHANGE_KINDS, type Capacity } from '@/lib/erp/benefits/noi-codes';

const id = z.string().min(1).max(40);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const line = z.string().max(400);
const reference = z.string().max(1000);
const version = z.number().int().min(1);
const hash = z.string().regex(/^[0-9a-fA-F]{64}$/);
const commandId = z.string().min(1).max(200).optional();
const page = { cursor: z.string().min(1).max(80).optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

const sickNote = z
    .object({
        form: z.literal('SICK_NOTE'),
        number: line,
        // A refused reason is refused by name before anything else reads it.
        reason: z.enum([...SICK_REASONS, ...REFUSED_SICK_REASONS]).transform((r) => r as SickReason),
        issuedOn: day,
        leaveFrom: day,
        leaveTo: day,
        /** What the note says about itself. */
        continuation: z.enum(['FIRST', 'CONTINUATION']),
        continuesNumber: line.nullable(),
        logNumber: line,
    })
    .strict();

const parent = z.object({ fullName: line, identifier: line.nullable() }).strict().nullable();

const application = z
    .object({
        form: z.enum([...APPLICATION_FORMS, ...REFUSED_FORMS]).transform((f) => f as ApplicationForm),
        // An application recorded before P32 comes back without its numbers until somebody states them.
        capacity: z.number().int().transform((n) => n as Capacity).nullable(),
        leaveReason: z.number().int().nullable(),
        leaveFrom: day,
        leaveTo: day,
        leaveOrder: z.object({ number: line, signedOn: day }).strict().nullable(),
        children: z
            .array(
                z
                    .object({
                        fullName: line,
                        bornOn: day,
                        identifier: line.nullable(),
                        birthCertificate: z.object({ number: line, issuedOn: day.nullable() }).strict().nullable(),
                        mother: parent,
                        father: parent,
                    })
                    .strict(),
            )
            .min(1)
            .max(10),
        dischargedOn: day.nullable(),
        adoption: z.object({ handedOverOn: day, courtOn: day }).strict().nullable(),
        logNumber: line,
    })
    .strict();

const details = z.union([sickNote, application]);
const serviceState = z.enum(['MET', 'NOT_MET', 'NOT_REQUIRED']);
const service = z
    .object({
        sixMonths: serviceState,
        sixMonthsReachedOn: day.nullable(),
        twelveMonths: serviceState,
        twelveMonthsReachedOn: day.nullable(),
        evidenceReference: reference,
    })
    .strict();

export const BenefitDocumentListQuery = z
    .object({ bookId: id.optional(), employmentId: id.optional(), openOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(), ...page })
    .strict();

export const BenefitDocumentBody = z
    .object({ employmentId: id, presentedOn: day, details, absenceId: id.nullable().optional(), service: service.nullable().optional(), commandId })
    .strict();

export const BenefitDocumentChangeBody = z
    .object({ expectedVersion: version, presentedOn: day.optional(), details: details.optional(), absenceId: id.nullable().optional(), service: service.optional() })
    .strict();

export const BenefitDocumentHoldBody = z.object({ expectedVersion: version, reference }).strict();
export const BenefitVersionBody = z.object({ expectedVersion: version }).strict();
export const BenefitDocumentWithdrawalBody = z.object({ expectedVersion: version, code: z.enum(WITHDRAWAL_CODES) }).strict();

export const BenefitDetailsBody = z
    .object({
        /** Null when nothing is recorded yet. */
        expectedVersion: version.nullable(),
        address: line,
        postcode: line,
        city: line,
        municipality: line,
        district: line,
        phone: line.nullable(),
        contactEmail: line.nullable(),
        insuredCode: line,
        /** Left out, the recorded account stays; null removes it. */
        account: z.object({ iban: line, bic: line, bank: line, declaredOn: day, filedBeforeOn: day.nullable() }).strict().nullable().optional(),
    })
    .strict();

export const NoiMandateListQuery = z.object({ bookId: id }).strict();
export const NoiMandateBody = z
    .object({ bookId: id, signerUserId: id, evidenceReference: reference, evidenceSha256: hash, validFrom: day, validTo: day.nullable().optional(), commandId })
    .strict();
export const NoiMandateRevocationBody = z.object({ expectedVersion: version, code: z.enum(MANDATE_REVOCATION_CODES) }).strict();

const paidLeave = z.object({ from: day, to: day, orderNumber: line, orderedOn: day }).strict();
export const NoiCertificateBody = z
    .object({
        /** The document's version on screen. */
        expectedVersion: version,
        recordCode: z.literal('DELETE').optional(),
        instructionReference: reference.nullable().optional(),
        insuredThatDay: z.boolean().optional(),
        probationIs: z.enum(['OPEN_ENDED', 'FIXED_TERM']).optional(),
        countIn: z.enum(['DAYS', 'HOURS']).optional(),
        interruptedFrom: day.nullable().optional(),
        paidLeave: paidLeave.nullable().optional(),
        otherCircumstances: z.string().max(4000).nullable().optional(),
        commandId,
    })
    .strict();

export const BenefitChangeBody = z
    .object({
        receivedOn: day,
        details: z
            .object({
                kinds: z.array(z.enum(CHANGE_KINDS)).min(1).max(CHANGE_KINDS.length),
                since: day.nullable(),
                diedOn: day.nullable(),
                paidLeave: paidLeave.nullable(),
                otherText: z.string().max(4000).nullable(),
                logNumber: line.nullable(),
            })
            .strict(),
        commandId,
    })
    .strict();
export const BenefitChangeCertificateBody = z.object({ expectedVersion: version, commandId }).strict();
export const BenefitChangeWithdrawalBody = z.object({ expectedVersion: version }).strict();
export const BenefitPaperLogQuery = z.object({ bookId: id, year: z.coerce.number().int().min(2016).max(2100) }).strict();

export const NoiCertificateListQuery = z
    .object({ bookId: id.optional(), documentId: id.optional(), status: z.enum(CERTIFICATE_STATUSES).optional(), ...page })
    .strict();
export const NoiCertificateApprovalBody = z.object({ expectedVersion: version, contentHash: hash, acceptedWarnings: z.array(z.string().max(60)).max(40) }).strict();
export const NoiCertificateDiscardBody = z.object({ expectedVersion: version, code: z.enum(CERTIFICATE_DISCARD_CODES) }).strict();

/**
 * Request schemas for payroll's declarations (Inflect Business P24). Strict: a
 * status, a total, a result or an approver in a body is a 400, never ignored.
 * A command id may come in the `Idempotency-Key` header instead of the body.
 */
import { z } from 'zod';
import { DECLARATION_ACQUISITIONS, PROTOCOL_MEDIA_TYPES } from '@/app-layer/usecases/erp/hr/declarations/outcomes';
import { NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/declarations/adapters';
import { DECLARATION_DISCARD_CODES, DECLARATION_KINDS, DECLARATION_OUTCOMES, INCREASE_BASES } from '@/lib/erp/declarations/contract';

const id = z.string().min(1).max(40);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const version = z.number().int().min(1);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const commandId = z.string().min(1).max(200).optional();
const moment = z.string().min(10).max(40);
const reference = z.string().max(200);
const codes = z.array(z.string().max(120)).max(50);
const acquisition = z.enum(DECLARATION_ACQUISITIONS);
const kind = z.enum(DECLARATION_KINDS);

export const DeclarationsQuerySchema = z.object({ bookId: id, declarationKind: kind.optional(), periodLabel: month.optional(), cursor: id.optional() }).strict();
export const DeclarationMonthQuery = z.object({ bookId: id, declarationKind: kind, periodLabel: month }).strict();
export const DeclarationPrepareBody = z
    .object({ bookId: id, declarationKind: kind, periodLabel: month, increaseBasis: z.enum(INCREASE_BASES).nullable().optional(), permissionReference: z.string().max(1000).nullable().optional(), commandId })
    .strict();
export const DeclarationSubmitBody = z.object({ expectedVersion: version }).strict();
export const DeclarationApproveBody = z.object({ expectedVersion: version, contentHash: hash, acceptedWarnings: z.array(z.string().max(60)).max(20) }).strict();
export const DeclarationDiscardBody = z.object({ expectedVersion: version, discardCode: z.enum(DECLARATION_DISCARD_CODES) }).strict();
export const DeclarationSheetQuery = z.object({ form: z.enum(['D1', 'D6']) }).strict();
export const DeclarationFileBody = DeclarationSheetQuery;
export const DeclarationNameBody = z.object({ familyName: z.string().max(120), initials: z.string().max(20), expectedVersion: version.nullable() }).strict();
const text = z.string().max(200);
const EmployerFilingBody = z
    .object({
        region: text, municipality: text, city: text, postCode: text, street: text, phone: text, email: text, noiOffice: z.number().int().nullable(),
        representative: z.object({ firstName: text, middleName: text, familyName: text, position: text }).strict(),
    })
    .strict();
export const DeclarationEmployerBody = z.object({ bookId: id, activityRow: z.string().max(10), filing: EmployerFilingBody.optional(), expectedVersion: version.nullable() }).strict();
export const DeclarationBookQuery = z.object({ bookId: id }).strict();

export const AttemptPrepareBody = z.object({ authorityId: id, ownerUserId: id, commandId }).strict();
export const CertificateAttemptBody = z.object({ mandateId: id, commandId }).strict();
export const AttemptHandOffBody = z
    .object({ attempts: z.array(z.object({ attemptId: id, expectedVersion: version, signedSha256: hash.optional(), recordsLostEffectId: id.optional() }).strict()).min(1).max(2), commandId })
    .strict();
/** One step a person reports, told apart by `step`. */
export const AttemptStepBody = z.discriminatedUnion('step', [
    z.object({ step: z.literal('SIGNING_REFUSED'), expectedVersion: version, code: z.enum(SIGNING_REFUSED_CODES), evidenceSha256: hash.optional(), commandId }).strict(),
    z.object({ step: z.literal('UNCERTAIN'), expectedVersion: version, code: z.enum(UNCERTAIN_CODES), commandId }).strict(),
    z.object({ step: z.literal('NOT_SENT'), expectedVersion: version, code: z.enum(NOT_SENT_CODES), evidenceSha256: hash.optional(), commandId }).strict(),
    z.object({ step: z.literal('RECEIPT'), expectedVersion: version, incomingNumber: reference, receivedAt: moment, acquisition, noticeSha256: hash.optional(), commandId }).strict(),
    z.object({ step: z.literal('RECEIPT_WITHDRAWN'), expectedVersion: version, code: z.enum(RECEIPT_WITHDRAWN_CODES), acquisition, evidenceSha256: hash, commandId }).strict(),
    z.object({ step: z.literal('OWNER_CHANGED'), expectedVersion: version, ownerUserId: id, commandId }).strict(),
    z
        .object({
            step: z.literal('DECISION'), expectedVersion: version, outcome: z.enum(DECLARATION_OUTCOMES), decidedAt: moment, acquisition, noticeSha256: hash, codes: codes.optional(),
            records: z.array(z.object({ recordId: id, outcome: z.enum(['ACCEPTED', 'REJECTED']), codes: codes.optional() }).strict()).max(20_000).optional(), commandId,
        })
        .strict(),
]);
/** Base64 of at most 2 MB. */
export const ProtocolBody = z.object({ contentBase64: z.string().min(4).max(2_800_000), mediaType: z.enum(PROTOCOL_MEDIA_TYPES) }).strict();

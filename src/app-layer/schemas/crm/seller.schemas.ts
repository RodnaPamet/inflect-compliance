/**
 * Request shapes of CRM's seller API (Inflect Business P03.2). Every body is
 * strict: a member the route does not take is a 400, never ignored, so a body
 * cannot name a workspace, a source or a creator. Lengths and the meaning of
 * each value are the usecases' to decide; these only say what may be sent.
 *
 * Enum values are spelled out rather than read from the generated client, so
 * a request never depends on which build of the client is running.
 */
import { z } from 'zod';
import { CRM_DISQUALIFY_REASONS } from '@/app-layer/usecases/crm/leads';
import { CRM_CONSENT_WITHDRAWAL_CODES } from '@/lib/crm/consent';

const id = z.string().min(1).max(64);
const shortText = z.string().max(300);
const version = z.number().int().min(1);
const ACCOUNT_STATUSES = ['PROSPECT', 'CUSTOMER', 'INACTIVE'] as const;
const VISIBILITIES = ['TEAM', 'PRIVATE'] as const;
const IDENTIFIER_KINDS = ['COMPANY_NUMBER', 'VAT_NUMBER'] as const;
const LEAD_STATUSES = ['NEW', 'QUALIFIED', 'CONVERTED', 'DISQUALIFIED'] as const;
const CHANNELS = ['EMAIL', 'PHONE'] as const;

/** A list page: `limit` and an opaque `cursor`. */
const page = {
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: id.optional(),
};

export const CrmIdentifierBody = z
    .object({ kind: z.enum(IDENTIFIER_KINDS), jurisdiction: z.string().max(8), value: z.string().max(64) })
    .strict();

/** `ids=a,b,c`: those accounts or people alone, of the ones the caller sees; one page holds them all. */
const idList = z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}(?:,[A-Za-z0-9_-]{1,64}){0,99}$/)
    .transform((ids) => [...new Set(ids.split(','))]);

export const CrmAccountListQuery = z
    .object({ status: z.enum(ACCOUNT_STATUSES).optional(), q: z.string().max(200).optional(), ids: idList.optional(), ...page })
    .strip();

export const CrmAccountCreateBody = z
    .object({
        name: shortText,
        status: z.enum(ACCOUNT_STATUSES).optional(),
        visibility: z.enum(VISIBILITIES).optional(),
        ownerUserId: id.nullable().optional(),
        identifiers: z.array(CrmIdentifierBody).max(10).optional(),
    })
    .strict();

export const CrmAccountUpdateBody = z
    .object({
        version,
        name: shortText.optional(),
        status: z.enum(ACCOUNT_STATUSES).optional(),
        visibility: z.enum(VISIBILITIES).optional(),
        ownerUserId: id.nullable().optional(),
    })
    .strict();

export const CrmAccountPersonBody = z.object({ personId: id, role: shortText.nullable().optional() }).strict();

export const CrmPersonListQuery = z.object({ q: z.string().max(200).optional(), ids: idList.optional(), ...page }).strip();

export const CrmPersonCreateBody = z
    .object({
        fullName: shortText,
        email: z.string().max(320).nullable().optional(),
        phone: z.string().max(64).nullable().optional(),
        visibility: z.enum(VISIBILITIES).optional(),
        ownerUserId: id.nullable().optional(),
        accountId: id.optional(),
        role: shortText.nullable().optional(),
    })
    .strict();

export const CrmPersonUpdateBody = z
    .object({
        version,
        fullName: shortText.optional(),
        email: z.string().max(320).nullable().optional(),
        phone: z.string().max(64).nullable().optional(),
        visibility: z.enum(VISIBILITIES).optional(),
        ownerUserId: id.nullable().optional(),
    })
    .strict();

export const CrmLeadListQuery = z
    .object({
        status: z.enum([...LEAD_STATUSES, 'OPEN']).optional(),
        queue: z.enum(['mine', 'unassigned', 'all']).optional(),
        ...page,
    })
    .strip();

export const CrmLeadCreateBody = z
    .object({
        companyName: shortText.nullable().optional(),
        personName: shortText.nullable().optional(),
        email: z.string().max(320).nullable().optional(),
        phone: z.string().max(64).nullable().optional(),
        companyNumber: z.string().max(64).nullable().optional(),
        companyJurisdiction: z.string().max(8).nullable().optional(),
        message: z.string().max(10_000).nullable().optional(),
        ownerUserId: id.nullable().optional(),
        /** The same key with the same lead returns the recorded lead (also read from `Idempotency-Key`). */
        submissionKey: z.string().max(200).optional(),
    })
    .strict();

export const CrmLeadAssignBody = z.object({ version, ownerUserId: id.nullable() }).strict();
export const CrmLeadVersionBody = z.object({ version }).strict();
export const CrmLeadDisqualifyBody = z.object({ version, reason: z.enum(CRM_DISQUALIFY_REASONS) }).strict();

export const CrmLeadConvertBody = z
    .object({
        version,
        accountId: id.optional(),
        accountName: shortText.optional(),
        personId: id.optional(),
        createPerson: z.boolean().optional(),
    })
    .strict();

export const CrmNoteBody = z.object({ text: z.string().min(1).max(10_000) }).strict();
export const CrmTimelineQuery = z.object(page).strip();

export const CrmSearchQuery = z
    .object({ q: z.string().max(200).default(''), perType: z.coerce.number().int().min(1).max(25).optional() })
    .strip();
export const CrmQuickSearchQuery = z.object({ q: z.string().max(200).default('') }).strip();

/** A contact point is sent in a body, never in a URL, so it stays out of access logs. */
export const CrmConsentWithdrawalBody = z
    .object({
        channel: z.enum(CHANNELS),
        value: z.string().min(1).max(320),
        purposeKey: z.string().min(1).max(64),
        code: z.enum(CRM_CONSENT_WITHDRAWAL_CODES),
    })
    .strict();

export const CrmConsentEligibilityBody = z
    .object({ channel: z.enum(CHANNELS), value: z.string().min(1).max(320), purposeKey: z.string().min(1).max(64) })
    .strict();

export const CrmIntakeFormListQuery = z
    .object({
        status: z.enum(['DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED']).optional(),
        limit: page.limit,
    })
    .strip();

export const CrmIntakeFormCreateBody = z.object({ title: shortText }).strict();

/** The definition's own shape is checked by the usecase, which names what is wrong. */
export const CrmIntakeFormPublishBody = z
    .object({ expectedVersion: z.number().int().min(0), definition: z.record(z.string(), z.unknown()) })
    .strict();

export const CrmIntakeFormStatusBody = z
    .object({ expectedVersion: z.number().int().min(0), status: z.enum(['PUBLISHED', 'PAUSED', 'ARCHIVED']) })
    .strict();

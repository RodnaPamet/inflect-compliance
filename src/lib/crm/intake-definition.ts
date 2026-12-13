/**
 * CRM intake forms (Inflect Business P03.1b): what a published form asks for,
 * and what a submission to it may carry. Pure: no I/O, no hashing.
 *
 * A form asks for some of seven fields and for up to five consents, one per
 * purpose, each on one channel (an e-mail address or a phone number). A
 * consent is never ticked by default, and its words are kept exactly as
 * published, so a grant always names the words the prospect agreed to.
 *
 * A submission is strict: a member the form did not ask for (a tenant, an
 * owner, a source, a field this version does not have) is refused, never
 * ignored, so a forged field never reaches a lead.
 */
import { z } from 'zod';

/** The fields a form may ask for, as `CrmLeadFields` names them. */
export const CRM_INTAKE_FIELDS = [
    'companyName',
    'personName',
    'email',
    'phone',
    'companyNumber',
    'companyJurisdiction',
    'message',
] as const;
export type CrmIntakeField = (typeof CRM_INTAKE_FIELDS)[number];

/** The channels a consent is given on, and the field that carries each. */
export const CRM_CONSENT_CHANNEL_FIELD = { EMAIL: 'email', PHONE: 'phone' } as const satisfies Record<
    'EMAIL' | 'PHONE',
    CrmIntakeField
>;
export type CrmConsentChannel = keyof typeof CRM_CONSENT_CHANNEL_FIELD;

/** At most this many consents on one form. */
export const CRM_INTAKE_CONSENTS_MAX = 5;
/** At most this many members a form's leads are offered to. */
export const CRM_INTAKE_ASSIGNEES_MAX = 5;
/** A consent's words, at most, in characters. */
export const CRM_CONSENT_LABEL_MAX = 1_000;
/** A submitted field's longest value, in characters (the message has its own bound). */
export const CRM_INTAKE_VALUE_MAX = 300;
/** A submitted message's longest value, in characters. */
export const CRM_INTAKE_MESSAGE_MAX = 5_000;
/** A submission key's shortest and longest form, in characters. */
export const CRM_INTAKE_KEY_MIN = 8;
export const CRM_INTAKE_KEY_MAX = 200;

/** A purpose's code: lower case, as the database CHECK reads it. */
export const CRM_PURPOSE_KEY = /^[a-z][a-z0-9_]{1,39}$/;
/** A source code: as the database CHECK reads it. */
export const CRM_SOURCE_CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const FieldSpec = z
    .object({
        field: z.enum(CRM_INTAKE_FIELDS),
        required: z.boolean(),
    })
    .strict();

const ConsentSpec = z
    .object({
        key: z.string().regex(CRM_PURPOSE_KEY, 'A purpose code is lower case letters, digits and underscores.'),
        channel: z.enum(['EMAIL', 'PHONE']),
        label: z.string().trim().min(1).max(CRM_CONSENT_LABEL_MAX),
    })
    .strict();

/** A form's definition as a person publishes it. */
export const CrmIntakeDefinitionSchema = z
    .object({
        fields: z.array(FieldSpec).min(1).max(CRM_INTAKE_FIELDS.length),
        consents: z.array(ConsentSpec).max(CRM_INTAKE_CONSENTS_MAX).default([]),
        sourceCode: z.string().regex(CRM_SOURCE_CODE, 'A source code is lower case letters, digits, - and _.'),
        assigneeUserIds: z.array(z.string().min(1).max(64)).max(CRM_INTAKE_ASSIGNEES_MAX).default([]),
        defaultJurisdiction: z
            .string()
            .regex(/^[A-Za-z]{2}$/)
            .transform((v) => v.toUpperCase())
            .nullish(),
    })
    .strict();
export type CrmIntakeDefinitionInput = z.input<typeof CrmIntakeDefinitionSchema>;
export type CrmIntakeDefinition = z.output<typeof CrmIntakeDefinitionSchema>;

/** Why a definition cannot be published, or null. Codes, never prose. */
export function intakeDefinitionProblem(def: CrmIntakeDefinition): string | null {
    const fields = new Set<string>();
    for (const f of def.fields) {
        if (fields.has(f.field)) return 'CRM_INTAKE_FIELD_TWICE';
        fields.add(f.field);
    }
    if (!fields.has('email') && !fields.has('phone')) return 'CRM_INTAKE_NEEDS_CONTACT';
    if (fields.has('companyJurisdiction') && !fields.has('companyNumber')) return 'CRM_INTAKE_JURISDICTION_WITHOUT_NUMBER';
    const purposes = new Set<string>();
    for (const c of def.consents) {
        if (purposes.has(c.key)) return 'CRM_INTAKE_PURPOSE_TWICE';
        purposes.add(c.key);
        if (!fields.has(CRM_CONSENT_CHANNEL_FIELD[c.channel])) return 'CRM_INTAKE_CONSENT_CHANNEL_NOT_ASKED';
    }
    if (new Set(def.assigneeUserIds).size !== def.assigneeUserIds.length) return 'CRM_INTAKE_ASSIGNEE_TWICE';
    return null;
}

/** A field as a version stores it. */
export interface StoredIntakeField {
    field: CrmIntakeField;
    required: boolean;
}

/** A consent as a version stores it: the words, and the hash of those words. */
export interface StoredIntakeConsent {
    key: string;
    channel: CrmConsentChannel;
    label: string;
    labelHash: string;
}

const StoredField = FieldSpec;
const StoredConsent = ConsentSpec.extend({ labelHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

/** A version's stored fields, re-read; a row that does not re-read is refused by the caller. */
export function readStoredFields(value: unknown): StoredIntakeField[] | null {
    const parsed = z.array(StoredField).safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** A version's stored consents, re-read. */
export function readStoredConsents(value: unknown): StoredIntakeConsent[] | null {
    const parsed = z.array(StoredConsent).safeParse(value);
    return parsed.success ? parsed.data : null;
}

const SubmittedText = z.string().max(CRM_INTAKE_VALUE_MAX);

/**
 * A submission as the public endpoint reads it. Strict at every level: a
 * tenant, an owner, a source or a status in the body is a 400.
 */
export const CrmIntakeSubmissionSchema = z
    .object({
        submissionKey: z.string().trim().min(CRM_INTAKE_KEY_MIN).max(CRM_INTAKE_KEY_MAX),
        formVersion: z.number().int().positive(),
        fields: z
            .object({
                companyName: SubmittedText.optional(),
                personName: SubmittedText.optional(),
                email: SubmittedText.optional(),
                phone: SubmittedText.optional(),
                companyNumber: SubmittedText.optional(),
                companyJurisdiction: SubmittedText.optional(),
                message: z.string().max(CRM_INTAKE_MESSAGE_MAX).optional(),
            })
            .strict(),
        consents: z.record(z.string().regex(CRM_PURPOSE_KEY), z.literal(true)).default({}),
    })
    .strict();
export type CrmIntakeSubmission = z.output<typeof CrmIntakeSubmissionSchema>;

/**
 * Why a submission does not fit the version it names, or null: a field the
 * version does not ask for, a required field left empty, a consent the
 * version does not offer, or a consent whose contact point was not given.
 */
export function intakeSubmissionProblem(
    submission: CrmIntakeSubmission,
    fields: readonly StoredIntakeField[],
    consents: readonly StoredIntakeConsent[],
): string | null {
    const asked = new Map(fields.map((f) => [f.field, f.required] as const));
    const given = submission.fields as Partial<Record<CrmIntakeField, string>>;
    for (const name of Object.keys(given) as CrmIntakeField[]) {
        if (!asked.has(name) && (given[name] ?? '').trim() !== '') return 'CRM_INTAKE_FIELD_NOT_ASKED';
    }
    for (const [name, required] of asked) {
        if (required && (given[name] ?? '').trim() === '') return 'CRM_INTAKE_FIELD_REQUIRED';
    }
    if (!(given.email ?? '').trim() && !(given.phone ?? '').trim()) return 'CRM_INTAKE_NEEDS_CONTACT';
    const offered = new Map(consents.map((c) => [c.key, c] as const));
    for (const key of Object.keys(submission.consents)) {
        const consent = offered.get(key);
        if (!consent) return 'CRM_INTAKE_CONSENT_NOT_OFFERED';
        if (!(given[CRM_CONSENT_CHANNEL_FIELD[consent.channel]] ?? '').trim()) return 'CRM_INTAKE_CONSENT_WITHOUT_CONTACT';
    }
    return null;
}

/**
 * The submission in one canonical form for its payload hash: the version, the
 * trimmed non-empty fields and the ticked consents, keys sorted. The key
 * itself is not part of it.
 */
export function canonicalIntakePayload(submission: CrmIntakeSubmission): string {
    const fields: Record<string, string> = {};
    for (const name of [...CRM_INTAKE_FIELDS].sort()) {
        const v = ((submission.fields as Record<string, string | undefined>)[name] ?? '').trim();
        if (v) fields[name] = v;
    }
    const consents = Object.keys(submission.consents).sort();
    return JSON.stringify({ v: submission.formVersion, f: fields, c: consents });
}

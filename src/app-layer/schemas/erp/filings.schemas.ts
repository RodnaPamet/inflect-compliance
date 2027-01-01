/**
 * Request schemas for ERP's НАП filing register and authorities (Inflect
 * Business P14.2b). Strict: a `tenantId`, `status`, `activationCodeHash` or a
 * credential field in a body is a 400, never ignored. An authority names a
 * vault reference to its secret, never the secret.
 */
import { z } from 'zod';
import { NAP_AUTHORITY_SERVICES } from '@/lib/erp/nap-authority';
import { NAP_CREDENTIAL_KINDS } from '@/lib/erp/nap-credential';
import { filingYearKnown } from '@/lib/erp/filing/contract';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const service = z.enum(['VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'SAF_T']);
/** A mandate may also cover the Employment Register (P22), which is no periodic filing. */
const authorityService = z.enum(NAP_AUTHORITY_SERVICES);
const version = z.number().int().min(1);

export const ErpFilingListQuery = z
    .object({
        bookId: z.string().max(40).optional(),
        status: z.enum(['OPEN', 'HANDED_OFF', 'FILED', 'NOT_REQUIRED']).optional(),
    })
    .strict();

export const ErpFilingCreateBody = z
    .object({
        bookId: z.string().max(40),
        service,
        periodLabel: z.string().max(22).refine(filingYearKnown, 'The year is out of range.'),
        deadline: day,
        channel: z.enum(['PORTAL_HANDOFF', 'NAP_DIRECT']).optional(),
        authorityId: z.string().max(40).nullable().optional(),
    })
    .strict();

/** `recordsLostEffectId`: the filing was made before a restore and settled outside ERP, and this records it here. */
export const ErpFilingHandOffBody = z.object({ authorityId: z.string().max(40), expectedVersion: version, recordsLostEffectId: z.string().max(40).optional() }).strict();

export const ErpFilingOutcomeBody = z
    .object({
        /** `OPEN` takes "not required" back when the filing is owed after all. */
        outcome: z.enum(['FILED', 'NOT_REQUIRED', 'OPEN']),
        filingReference: z.string().max(200).optional(),
        filedOn: day.optional(),
        expectedVersion: version,
    })
    .strict();

export const ErpNapAuthorityRequestBody = z
    .object({
        taxpayerId: z.string().max(20),
        representativeRef: z.string().max(200),
        services: z.array(authorityService).min(1).max(NAP_AUTHORITY_SERVICES.length),
        credentialKind: z.enum(NAP_CREDENTIAL_KINDS),
        secretRef: z.string().max(300),
        delegationEvidenceRef: z.string().max(300),
        validFrom: day,
        validTo: day,
    })
    .strict();

export const ErpNapAuthorityActivateBody = z.object({ activationCode: z.string().max(100), expectedVersion: version }).strict();

export const ErpNapAuthorityRevokeBody = z
    .object({ revocationCode: z.enum(['MANDATE_ENDED', 'SECRET_COMPROMISED', 'WRONG_SCOPE', 'OTHER']), expectedVersion: version })
    .strict();

export const ErpNapAuthorityCheckBody = z.object({ outcome: z.enum(['OK', 'MISMATCH', 'UNREACHABLE']) }).strict();

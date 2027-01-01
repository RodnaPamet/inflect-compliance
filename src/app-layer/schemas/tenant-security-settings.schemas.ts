import { z } from 'zod';

import { MAX_KEY_ROTATION_DAYS, MIN_KEY_ROTATION_DAYS } from '@/lib/agentic/credential-hygiene';
import { MAX_INCIDENT_AUTHORITY_LENGTH } from '@/lib/incidents/authority';
import { DELEGATIONS_PER_TURN_MIN, TOOL_CALLS_PER_TURN_MIN, TURN_CAP_MAX } from '@/lib/agentic/turn-caps';

const ROTATION_DAYS_MESSAGE =
    `apiKeyRotationDays must be a whole number of days from ${MIN_KEY_ROTATION_DAYS} to ` +
    `${MAX_KEY_ROTATION_DAYS}, or null to use the product default`;

/**
 * Tenant security-settings patch.
 *
 * PATCH-SHAPED BY CONSTRUCTION. Every key is `.optional()`, and the nullable
 * ones accept an explicit `null` to CLEAR. The distinction matters: `undefined`
 * (key absent) means "leave alone", `null` means "unset". The usecase writes
 * only keys that are present, which is what keeps this writer from clobbering
 * `updateTenantMfaPolicy`, the other writer on the same row.
 *
 * `.strict()` so a typo in a field name is a 400 rather than a silently
 * ignored setting — a settings form that appears to save but does not is worse
 * than one that errors.
 *
 * `mfaPolicy` and `sessionMaxAgeMinutes` are deliberately ABSENT: they are
 * owned by `UpdateMfaPolicyInput` on the MFA policy route. Accepting them here
 * too would give one field two owners.
 */
export const UpdateTenantSecuritySettingsInput = z
    .object({
        /** Null = unlimited (the legacy behaviour the column documents). */
        maxConcurrentSessions: z.number().int().min(1).max(100).nullable().optional(),

        /**
         * Null disables audit streaming. The URL is additionally checked
         * against the SSRF structural guard in the usecase — the schema only
         * enforces shape, because "is this a permitted destination" is a
         * security decision that belongs next to the guard, not in Zod.
         */
        auditStreamUrl: z.string().url().nullable().optional(),

        /**
         * PLAINTEXT in. Persisted to `auditStreamSecretEncrypted`, which the
         * Epic B field-encryption middleware encrypts on write. Never returned
         * by any read — the config exposes `hasAuditStreamSecret` instead.
         */
        auditStreamSecret: z.string().min(16).nullable().optional(),

        aiGuardMode: z.enum(['STRICT', 'BALANCED', 'AUDIT']).optional(),
        aiResidency: z.enum(['EXTERNAL', 'LOCAL_ONLY']).optional(),
        aiLocalBaseUrl: z.string().url().nullable().optional(),
        aiLocalModel: z.string().min(1).max(200).nullable().optional(),

        /**
         * The user accountable for recertifications this product raises
         * without a human asking. Null clears it, which turns automated
         * recertification off for the tenant.
         *
         * SHAPE ONLY here. Whether the id names an ACTIVE member of THIS
         * tenant is a tenant-scoped question the usecase answers against the
         * membership table, for the same reason the audit-stream URL's
         * destination check lives there: Zod can say what a cuid looks like,
         * not who holds a seat.
         */
        recertificationOwnerUserId: z.string().cuid().nullable().optional(),

        /** When true, an MFA verification failure denies rather than degrades. */
        mfaFailClosed: z.boolean().optional(),
        /**
         * Epic Agentic — the per-tenant agent-registration gate on `/api/mcp`.
         * A plain boolean: it is either enforcing or it is not, and there is no
         * third state worth expressing. Absence of the key means "leave it
         * alone", per this schema's patch semantics.
         */
        requireRegisteredAgent: z.boolean().optional(),
        /**
         * Whether the framework Coverage tab shows the evidence-gap panel to
         * admins (owner decision, 2026-12-18). Default off. A plain boolean.
         */
        evidenceGapPanelEnabled: z.boolean().optional(),
        /** Whether that tab compares two dates of the coverage history. Default off. */
        coverageHistoryEnabled: z.boolean().optional(),
        /**
         * The API-key rotation age the credential-hygiene pass applies, in
         * whole days (#3708). Null clears it, and the pass then applies the
         * product default and SAYS it is the default. The range is the DB
         * CHECK's, read from the same constants the pass uses — this refusal
         * is the readable one; the CHECK is the backstop for any other writer.
         */
        apiKeyRotationDays: z
            .number()
            .int(ROTATION_DAYS_MESSAGE)
            .min(MIN_KEY_ROTATION_DAYS, ROTATION_DAYS_MESSAGE)
            .max(MAX_KEY_ROTATION_DAYS, ROTATION_DAYS_MESSAGE)
            .nullable()
            .optional(),
        /**
         * The NIS2 Article 23 authority incidents name as the one to notify.
         * Free text; null clears it. The usecase strips markup, trims, reads an
         * empty value as a clear and re-checks the length after that.
         */
        incidentAuthority: z
            .string()
            .max(
                MAX_INCIDENT_AUTHORITY_LENGTH,
                `incidentAuthority must be at most ${MAX_INCIDENT_AUTHORITY_LENGTH} characters`,
            )
            .nullable()
            .optional(),
        /**
         * The workspace's narrowing of the two per-turn caps (#4594). Null
         * follows the organization's ceiling. The ranges are the CHECKs'; a
         * value above the organization's CURRENT ceiling is refused by the
         * usecase (`TURN_CAP_ABOVE_ORGANIZATION_CEILING`), which can read it.
         */
        agentMaxSubagentsPerTurn: z
            .number()
            .int()
            .min(DELEGATIONS_PER_TURN_MIN)
            .max(TURN_CAP_MAX)
            .nullable()
            .optional(),
        agentMaxToolCallsPerTurn: z
            .number()
            .int()
            .min(TOOL_CALLS_PER_TURN_MIN)
            .max(TURN_CAP_MAX)
            .nullable()
            .optional(),
    })
    .strict();

export type UpdateTenantSecuritySettingsInput = z.infer<
    typeof UpdateTenantSecuritySettingsInput
>;

/**
 * Zod schemas for MFA & Session Security inputs.
 */
import { z } from 'zod';

// ─── MFA Policy ─────────────────────────────────────────────────────

export const MfaPolicyEnum = z.enum(['DISABLED', 'OPTIONAL', 'REQUIRED']);
export type MfaPolicyType = z.infer<typeof MfaPolicyEnum>;

export const UpdateMfaPolicyInput = z.object({
    mfaPolicy: MfaPolicyEnum,
    sessionMaxAgeMinutes: z
        .number()
        .int()
        .min(5, 'Session max age must be at least 5 minutes')
        .max(43200, 'Session max age cannot exceed 30 days')
        .nullable()
        .optional(),
});
export type UpdateMfaPolicyInputType = z.infer<typeof UpdateMfaPolicyInput>;

// ─── MFA Enrollment ─────────────────────────────────────────────────

export const VerifyMfaInput = z.object({
    code: z
        .string()
        .length(6, 'TOTP code must be exactly 6 digits')
        .regex(/^\d{6}$/, 'TOTP code must be numeric'),
});
export type VerifyMfaInputType = z.infer<typeof VerifyMfaInput>;

// ─── Passkeys ───────────────────────────────────────────────────────

/** Bytes the browser sends as base64url, bounded: none of them is large. */
const base64url = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const credentialId = base64url(1400);

/** What `navigator.credentials.create` returned, as JSON. Other members are dropped. */
export const PasskeyAttestationSchema = z.object({
    id: credentialId,
    rawId: credentialId,
    type: z.literal('public-key'),
    response: z.object({
        clientDataJSON: base64url(4_000),
        attestationObject: base64url(20_000),
        transports: z.array(z.string().min(1).max(32)).max(10).optional(),
    }),
});
export type PasskeyAttestation = z.infer<typeof PasskeyAttestationSchema>;

/** What `navigator.credentials.get` returned, as JSON. Other members are dropped. */
export const PasskeyAssertionSchema = z.object({
    id: credentialId,
    rawId: credentialId,
    type: z.literal('public-key'),
    response: z.object({
        clientDataJSON: base64url(4_000),
        authenticatorData: base64url(4_000),
        signature: base64url(4_000),
    }),
});
export type PasskeyAssertion = z.infer<typeof PasskeyAssertionSchema>;

export const FinishPasskeyEnrollmentInput = z.object({ response: PasskeyAttestationSchema });
export const VerifyPasskeyChallengeInput = z.object({ response: PasskeyAssertionSchema });

/** The secret of a phone link (`passkey-phone.ts`): 32 bytes, base64url. */
const phoneLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const OpenPhonePasskeyInput = z.object({ token: phoneLinkToken });
export const AnswerPhonePasskeyInput = z.object({
    token: phoneLinkToken,
    response: z.union([PasskeyAttestationSchema, PasskeyAssertionSchema]),
});
export const FinishPhonePasskeyInput = z.object({ token: phoneLinkToken, number: z.string().regex(/^\d{6}$/) });

// ─── Session Revocation ─────────────────────────────────────────────

export const RevokeSessionsInput = z.object({
    targetUserId: z.string().cuid().optional(), // If absent, revoke current user's sessions
});
export type RevokeSessionsInputType = z.infer<typeof RevokeSessionsInput>;

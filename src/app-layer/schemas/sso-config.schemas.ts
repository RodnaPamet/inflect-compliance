import { z } from 'zod';
import { httpUrl } from '@/lib/schemas/http-url';

// ─── Stored secrets ──────────────────────────────────────────────────

/** The config fields that hold a secret: never sent back to the browser. */
export const SSO_SECRET_KEYS = ['clientSecret', 'certificate', 'privateKey'] as const;

/**
 * What the admin page shows in place of a stored secret, and what it sends
 * back when the admin left that field alone. On a save, this value means
 * "keep what is stored" (`upsertTenantSsoConfig`).
 *
 * The page used to "keep" a secret by sending back the configJson the API
 * had given it, which was already masked, so every save of an existing
 * provider overwrote its client secret or certificate with these bullets.
 */
export const SSO_SECRET_MASK = '••••••••';

/** A provider's config with every stored secret replaced by the mask. */
export function maskSsoSecrets(config: Record<string, unknown>): Record<string, unknown> {
    const masked = { ...config };
    for (const key of SSO_SECRET_KEYS) {
        if (typeof masked[key] === 'string' && masked[key]) masked[key] = SSO_SECRET_MASK;
    }
    return masked;
}

/**
 * Zod schemas for Enterprise SSO configuration validation.
 *
 * These schemas validate input for creating/updating tenant identity providers
 * and define the expected structure of IdP-specific configuration blobs.
 */

// ─── Enums ───────────────────────────────────────────────────────────

export const IdentityProviderTypeSchema = z.enum(['SAML', 'OIDC']);
export type IdentityProviderType = z.infer<typeof IdentityProviderTypeSchema>;

// ─── SAML Configuration ──────────────────────────────────────────────

/**
 * SAML provider configuration.
 *
 * `entityId` + `ssoUrl` + `certificate` are ALWAYS required.
 *
 * `metadataUrl` is accepted as a reference/documentation field, but it is
 * NOT a substitute for those three: nothing in this codebase fetches or
 * parses IdP metadata XML. The schema used to accept a metadataUrl-only
 * config, which saved successfully and then failed at sign-in with a
 * `configurationError` from `/api/auth/sso/saml/start` — the admin got a
 * success message and a provider that could never work. Rejecting at save
 * time keeps the failure where the operator can act on it.
 *
 * If metadata fetch/parse is ever implemented, relax this refinement in
 * the SAME diff that lands the fetcher — never before.
 */
export const SamlConfigSchema = z.object({
    /** URL to the IdP's SAML metadata XML — reference only; NOT fetched or parsed. */
    metadataUrl: z.string().url().optional(),
    /** IdP Entity ID */
    entityId: z.string().min(1).optional(),
    /** SSO login URL */
    ssoUrl: z.string().url().optional(),
    /** SSO logout URL */
    sloUrl: z.string().url().optional(),
    /** Base64-encoded X.509 signing certificate */
    certificate: z.string().min(1).optional(),
    /** NameID format (default: emailAddress) */
    nameIdFormat: z.string().optional(),
    /** Whether to sign authn requests */
    signRequests: z.boolean().default(false),
}).superRefine((data, ctx) => {
    const missing = (['entityId', 'ssoUrl', 'certificate'] as const).filter((k) => !data[k]);
    if (missing.length === 0) return;

    const message = data.metadataUrl
        ? `A metadata URL alone is not enough — this deployment does not fetch IdP metadata. ` +
          `Enter the values from your IdP's metadata directly. Missing: ${missing.join(', ')}.`
        : `SAML requires entityId, ssoUrl and certificate. Missing: ${missing.join(', ')}.`;

    // Attach the issue to every missing field so a form can highlight them,
    // and once at the object root so a plain error read still says why.
    for (const key of missing) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
    }
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message });
});

export type SamlConfig = z.infer<typeof SamlConfigSchema>;

// ─── OIDC Configuration ──────────────────────────────────────────────

export const OidcConfigSchema = z.object({
    /** OIDC Issuer URL (e.g. https://login.example.com) */
    issuer: z.string().url(),
    /** Client ID */
    clientId: z.string().min(1),
    /** Client Secret (encrypted at rest in production) */
    clientSecret: z.string().min(1),
    /** Scopes to request (default: openid email profile) */
    scopes: z.array(z.string()).default(['openid', 'email', 'profile']),
    /** Well-known discovery URL override */
    discoveryUrl: z.string().url().optional(),
});

export type OidcConfig = z.infer<typeof OidcConfigSchema>;

// ─── Email Domain Validation ─────────────────────────────────────────

const EmailDomainSchema = z.string()
    .min(3)
    .max(253)
    .regex(
        /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/,
        'Invalid domain format'
    )
    .transform((d) => d.toLowerCase());

// ─── Upsert Input ────────────────────────────────────────────────────

/**
 * The addresses sign-in goes to. Held to `httpUrl()` when they are saved, not
 * in the two schemas above: sign-in reads the stored configuration through
 * those, and a provider saved earlier must keep working. `sloUrl` and
 * `metadataUrl` are left out: nothing reads them, and the admin form does not
 * show them, so a refusal there would name a field nobody can see.
 */
const CONFIG_ADDRESSES = {
    SAML: ['ssoUrl'],
    OIDC: ['issuer', 'discoveryUrl'],
} as const;

export const UpsertSsoConfigInput = z.object({
    /** Optional ID for updates — omit for create */
    id: z.string().cuid().optional(),
    /** Human-readable name */
    name: z.string().min(1).max(100),
    /** Provider type */
    type: IdentityProviderTypeSchema,
    /** Whether this provider is active */
    isEnabled: z.boolean().default(false),
    /** Whether local login is disabled when this provider is active */
    isEnforced: z.boolean().default(false),
    /** Domains associated with this IdP */
    emailDomains: z.array(EmailDomainSchema).default([]),
    /** IdP-specific configuration — will be validated by type */
    config: z.record(z.string(), z.unknown()),
    /**
     * Allow JIT (just-in-time) provisioning of users whose email matches
     * allowed domains. Left out, a save keeps the stored setting (off for a
     * new provider): the admin page never sends it.
     */
    allowJitProvisioning: z.boolean().optional(),
    /** Default role for JIT-provisioned users (restricted to safe roles). Left out, kept as stored. */
    jitDefaultRole: z.enum(['READER', 'EDITOR']).optional(),
}).superRefine((data, ctx) => {
    // Validate config shape based on provider type
    if (data.type === 'SAML') {
        const result = SamlConfigSchema.safeParse(data.config);
        if (!result.success) {
            for (const issue of result.error.issues) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['config', ...issue.path],
                    message: issue.message,
                });
            }
        }
    } else if (data.type === 'OIDC') {
        const result = OidcConfigSchema.safeParse(data.config);
        if (!result.success) {
            for (const issue of result.error.issues) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['config', ...issue.path],
                    message: issue.message,
                });
            }
        }
    }

    for (const key of CONFIG_ADDRESSES[data.type]) {
        const value = data.config[key];
        // A value that is no address at all is already refused above.
        if (typeof value !== 'string' || !URL.canParse(value)) continue;
        for (const issue of httpUrl().safeParse(value).error?.issues ?? []) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', key], message: issue.message });
        }
    }
});

export type UpsertSsoConfigInput = z.infer<typeof UpsertSsoConfigInput>;

// ─── Output Shape ────────────────────────────────────────────────────

export const SsoConfigOutput = z.object({
    id: z.string(),
    tenantId: z.string(),
    type: IdentityProviderTypeSchema,
    name: z.string(),
    isEnabled: z.boolean(),
    isEnforced: z.boolean(),
    emailDomains: z.array(z.string()),
    configJson: z.record(z.string(), z.unknown()),
    createdAt: z.date(),
    updatedAt: z.date(),
});

export type SsoConfigOutput = z.infer<typeof SsoConfigOutput>;

// Side effect — set Zod's `jitless` flag (browser only) before any schema
// here is parsed, so Zod's CSP-violating `new Function` probe never fires.
// Since #4764 this module declares no client variables and is kept off the
// client graph by a guard, so the browser parse that first motivated this
// import now happens in `src/env-client.ts`, which carries it too. Kept here
// because `src/middleware.ts` and the edge runtime import this file, and the
// flag is a cheap global either way. See src/lib/zod-jitless.ts.
import '@/lib/zod-jitless';
import { parseCidr } from "@/lib/security/cidr";
import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';
import { DEV_FALLBACK_DATA_ENCRYPTION_KEY, isPlaceholderEncryptionKey } from '@/lib/security/encryption-constants';
import { isPlainWebAddress } from '@/lib/security/plain-web-address';
import { checkProductionPmCalendarSync } from '@/lib/security/startup-pm-calendar-sync-check';
import { checkProductionPmSlack } from '@/lib/security/startup-pm-slack-check';
import { checkProductionPmFiles } from '@/lib/security/startup-pm-files-check';
import { checkProductionPmImports } from '@/lib/security/startup-pm-imports-check';
import { checkProductionPmIntakeEmail } from '@/lib/security/startup-pm-intake-email-check';
import { MAX_CONCURRENCY_CAP } from '@/lib/agentic/run-concurrency';
import { AGENT_FLUE_MODEL_DEFAULT } from '@/lib/ai/model-defaults';
import { checkWebBotAuthSeed, seedRefusalMessage } from '@/lib/web-bot-auth/seed';
import { templatePasswordRefusal, templateSecretRefusal } from '@/lib/security/template-secrets';

/**
 * Treat an EMPTY value as absent — #4564, and it is load-bearing rather than
 * tidy.
 *
 * Compose and shell defaults produce empty strings, not absent variables:
 * `"${VAR:-}"` is how every optional value in this stack is defaulted, and
 * there is no way to omit a variable conditionally. So a schema that rejects
 * `''` makes an operator who left the line in but blank fail env validation,
 * and the container does not boot — a working state turned into an outage by a
 * variable nobody set.
 *
 * `SANDBOX_RUNTIME_HEALTH_URL` below spells this out inline because it was the
 * variable that found the problem. This helper is the same coercion for the
 * ones that followed.
 */
const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
    z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);

/** In production, refuse a secret still holding an environment template's published value. */
const notTemplateSecret = (name: string) => (val: string, ctx: z.RefinementCtx) => {
    const message = templateSecretRefusal(name, val, process.env);
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
};
/** The same for the password inside a connection URL. */
const notTemplatePassword = (name: string) => (val: string, ctx: z.RefinementCtx) => {
    const message = templatePasswordRefusal(name, val, process.env);
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
};

export const env = createEnv({
    /**
     * Specify your server-side environment variables schema here. This way you can ensure the app
     * isn't built with invalid env vars.
     */
    server: {
        NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
        DATABASE_URL: z.string().url().superRefine(notTemplatePassword('DATABASE_URL')),
        // Direct connection to Postgres (bypasses PgBouncer).
        // Used by Prisma for migrations, schema push, and introspection.
        // Falls back to DATABASE_URL if not set (non-pooled environments).
        DIRECT_DATABASE_URL: z.string().url()
            .superRefine(notTemplatePassword('DIRECT_DATABASE_URL')).optional(),
        // Read-replica connection string (via the replica's PgBouncer).
        // When set, reads explicitly marked as replica-tolerant
        // (dashboards, aggregations, reporting) route to the replica via
        // `prismaRead` + `runInTenantReadContext`; writes + read-after-write
        // + auth/billing stay on DATABASE_URL. Unset = single-DB mode
        // (all traffic on DATABASE_URL). See docs/database-routing.md.
        DATABASE_READ_URL: z.string().url()
            .superRefine(notTemplatePassword('DATABASE_READ_URL')).optional(),

        // Redis (rate limits, BullMQ jobs, session/cache coordination)
        //
        // Schema layer carries the optional() shape so dev/test boots
        // without Redis (rate-limit middleware + audit-stream buffer
        // both fall back to in-memory). The production-required
        // contract is enforced by the per-field superRefine() below
        // (mirrors the GAP-03 DATA_ENCRYPTION_KEY pattern).
        //
        // GAP-13 — Redis is REQUIRED in production. Without it three
        // production-load-bearing controls collapse into no-ops:
        //   - login brute-force throttle (Epic A.3)
        //   - invite-redemption rate limit
        //   - email-dispatch rate limit
        // Refuse to boot rather than ship with the limits stripped.
        //
        // Production also requires the Redis URL to be AUTHENTICATED:
        // a bare `redis://host:6379` (no password) is rejected. An
        // unauthenticated Redis that is network-reachable is wide
        // open — anyone who can reach the port can read sessions,
        // dump rate-limit counters, and enqueue jobs. The URL must
        // parse and carry a non-empty password in its userinfo
        // (`redis://:PASSWORD@HOST:6379`, `redis://user:pw@host`, or
        // `rediss://:token@host` for TLS managed Redis). The
        // `rediss://` scheme is NOT required — a same-host compose
        // service on an internal docker network is acceptable with
        // password auth alone.
        REDIS_URL: z
            .string()
            .optional()
            .superRefine((val, ctx) => {
                if (process.env.NODE_ENV !== 'production') return;
                if (!val) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'REDIS_URL is REQUIRED in production. ' +
                            'Rate limits, queues, and session coordination depend on it. ' +
                            'Set REDIS_URL to your Redis / ElastiCache connection string ' +
                            '(e.g. redis://:PASSWORD@HOST:6379) before deploying.',
                    });
                    return;
                }
                let url: URL;
                try {
                    url = new URL(val);
                } catch {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'REDIS_URL is not a valid URL. ' +
                            'Expected redis://:PASSWORD@HOST:6379 ' +
                            '(or rediss:// for TLS).',
                    });
                    return;
                }
                if (!url.password) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'REDIS_URL must be AUTHENTICATED in production. ' +
                            'A bare redis://HOST:6379 leaves Redis open to anyone ' +
                            'who can reach the port — sessions, rate-limit counters, ' +
                            'and the job queue all live there. Set a password: ' +
                            'redis://:PASSWORD@HOST:6379 (or rediss:// for TLS).',
                    });
                    return;
                }
                notTemplatePassword('REDIS_URL')(val, ctx);
            }),

        // NextAuth
        NEXTAUTH_URL: z.preprocess(
            // This makes Vercel deployments not fail if you don't set NEXTAUTH_URL
            // Since NextAuth automatically uses the VERCEL_URL if present.
            (str) => process.env.VERCEL_URL ? process.env.VERCEL_URL : str,
            process.env.VERCEL ? z.string().optional() : z.string().url()
        ),
        AUTH_URL: z.preprocess(
            (str) => process.env.VERCEL_URL ? process.env.VERCEL_URL : str,
            process.env.VERCEL ? z.string().optional() : z.string().url()
        ),
        AUTH_SECRET: z.string().min(16, "AUTH_SECRET must be at least 16 characters long")
            .superRefine(notTemplateSecret('AUTH_SECRET')),
        JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters long")
            .superRefine(notTemplateSecret('JWT_SECRET')),

        // Providers
        GOOGLE_CLIENT_ID: z.string().min(1, "Google Client ID is required"),
        GOOGLE_CLIENT_SECRET: z.string().min(1, "Google Client Secret is required"),
        MICROSOFT_CLIENT_ID: z.string().min(1, "Microsoft Client ID is required"),
        MICROSOFT_CLIENT_SECRET: z.string().min(1, "Microsoft Client Secret is required"),
        MICROSOFT_TENANT_ID: z.string().default("common"),

        // Rate Limiting
        RATE_LIMIT_ENABLED: z.enum(["0", "1"]).optional(),
        RATE_LIMIT_MODE: z.enum(["upstash", "memory"]).default("upstash"),
        // Every sign-in owes a second factor unless this is "0". Unset is ON,
        // except under AUTH_TEST_MODE=1. Read only by
        // src/lib/auth/second-factor-floor.ts.
        MFA_REQUIRED_FOR_EVERYONE: z.enum(["0", "1"]).optional(),
        // AUTH_TEST_MODE must NEVER be "1" in production. It is not a
        // single switch — setting it strips four production controls at
        // once, each in a different file, none of which announces itself:
        //   - src/lib/auth/credentials.ts:209    credentials sign-in gate
        //   - src/lib/auth/credential-rate-limit.ts:103
        //                                        login brute-force throttle
        //                                        becomes a NO-OP (Epic A.3)
        //   - src/lib/rate-limit/authRateLimit.ts:143   auth tier bypassed
        //   - src/lib/rate-limit/apiReadRateLimit.ts:190 read tier bypassed
        //
        // So a production process with this set accepts username/password
        // auth AND has no brute-force protection AND no rate limiting on
        // either tier. Refuse to boot instead, on the GAP-03 /
        // DATA_ENCRYPTION_KEY pattern.
        //
        // Nothing was exposed when this was written — docs/ci-local.md:122
        // already promised "the production app will never have this enabled
        // unless explicitly set", no tracked env template sets it, and the
        // live VM was verified clean (2026-08-17: zero occurrences in
        // /opt/inflect/.env.prod and in the running container's env). What
        // was missing was anything ENFORCING that promise: a single
        // explicit set, anywhere in a deploy chain, silently strips the four
        // controls above.
        AUTH_TEST_MODE: z
            .enum(["0", "1"])
            .optional()
            .superRefine((val, ctx) => {
                if (process.env.NODE_ENV !== 'production') return;
                // `next start` forces NODE_ENV=production even under test
                // (see playwright.config.ts's webServer comment), so the
                // E2E server would otherwise trip this. NEXT_TEST_MODE is
                // set only by that webServer and scripts/e2e-local.mjs.
                if (process.env.NEXT_TEST_MODE === '1') return;
                // The non-Playwright harnesses — ci.yml `load-smoke`,
                // load-test.yml, dast.yml, dast-full.yml — also boot a
                // production build with AUTH_TEST_MODE=1 and cannot use
                // NEXT_TEST_MODE (it reroutes distDir). See the matching
                // exemption in src/instrumentation.ts for why a second one
                // does not weaken the check.
                if (process.env.SYNTHETIC_TEST_HARNESS === '1') return;
                if (val === '1') {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'AUTH_TEST_MODE must not be "1" in production. It enables ' +
                            'credentials sign-in AND disables the login brute-force ' +
                            'throttle and both rate-limit tiers. Remove it from the ' +
                            'production environment.',
                    });
                }
            }),
        // The PM module's fixed "today" for the E2E server (Islestone; module
        // map, F2; Islestone's owner decision 180). Read only by
        // `src/lib/pm/clock.ts`: every PM cycle, repeat, due window and
        // reminder reads one day for a whole Playwright run, so a run that
        // crosses midnight cannot split a spec across two days. A production
        // process refuses it unless it is the E2E server (NEXT_TEST_MODE=1),
        // as AUTH_TEST_MODE is refused.
        PM_E2E_TODAY: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/, 'PM_E2E_TODAY is a date, YYYY-MM-DD.')
            .optional()
            .superRefine((val, ctx) => {
                if (val === undefined || process.env.NODE_ENV !== 'production') return;
                if (process.env.NEXT_TEST_MODE === '1') return;
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: 'PM_E2E_TODAY must not be set in production: it fixes the PM module\'s "today" for the E2E server only.',
                });
            }),
        // When "1", the Credentials provider rejects sign-ins whose User row
        // has `emailVerified = null`. See src/lib/auth/credentials.ts. Default
        // is OFF so existing deployments behave unchanged until verification
        // flow ships.
        AUTH_REQUIRE_EMAIL_VERIFICATION: z.enum(["0", "1"]).optional(),
        UPSTASH_REDIS_REST_URL: z.string().url().optional(),
        UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),

        // File Storage
        UPLOAD_DIR: z.string().min(1, "UPLOAD_DIR must be specified"),
        FILE_STORAGE_ROOT: z.string().optional(),
        FILE_MAX_SIZE_BYTES: z.coerce.number().optional(),
        FILE_ALLOWED_MIME: z.string().optional(),

        // Cloud Storage (S3/R2/MinIO)
        STORAGE_PROVIDER: z.enum(["local", "s3"]).default("s3"),
        S3_BUCKET: z.string().optional(),
        S3_REGION: z.string().optional(),
        S3_ENDPOINT: z.string().optional(),
        S3_ACCESS_KEY_ID: z.string().optional(),
        S3_SECRET_ACCESS_KEY: z.string().optional(),

        // The PM module's malware scanner; nothing else scans a file.
        CLAMAV_HOST: z.string().optional(),                  // ClamAV daemon host (e.g. clamav:3310)

        // Agent-action receipts (pipelock mediator). The mediator's Ed25519
        // PUBLIC signing key — used to VERIFY ingested action receipts. NOT a
        // secret (public half of the keypair); the private half stays with the
        // pipelock daemon and is never stored here. Accepts base64 or hex; the
        // ingest usecase normalises it. Absent ⇒ every receipt is flagged
        // verified:false (fail-safe: unverifiable, never auto-trusted).
        PIPELOCK_PUBLIC_KEY: z.string().optional(),

        // Data Protection (Epic 8) — GAP-03 enforcement.
        //
        // Schema layer: optional() carries the *shape* (string ≥32 chars
        // when present). The production-required + dev-fallback-rejection
        // contract is enforced by the per-field superRefine() below,
        // which reads the same `process.env.NODE_ENV` the schema is
        // about to validate. Two-stage so the field-level error message
        // points at DATA_ENCRYPTION_KEY rather than a top-level object
        // refinement that prints the whole env shape.
        DATA_ENCRYPTION_KEY: z
            .string()
            .min(32, "DATA_ENCRYPTION_KEY must be at least 32 characters")
            .optional()
            .superRefine((val, ctx) => {
                // GAP-03 — production cannot boot without an encryption
                // key. Read NODE_ENV from process.env directly because
                // the parsed `env.NODE_ENV` is not yet available at
                // refine time (zod parses fields independently).
                if (process.env.NODE_ENV !== 'production') return;
                if (!val) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'DATA_ENCRYPTION_KEY is REQUIRED in production. ' +
                            'Generate with: openssl rand -base64 48',
                    });
                    return;
                }
                if (val === DEV_FALLBACK_DATA_ENCRYPTION_KEY) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'DATA_ENCRYPTION_KEY equals the documented dev ' +
                            'fallback. Refusing to boot — generate a real ' +
                            'key with: openssl rand -base64 48',
                    });
                }
                if (isPlaceholderEncryptionKey(val)) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message:
                            'DATA_ENCRYPTION_KEY is still the placeholder from ' +
                            'an environment template. Refusing to boot — ' +
                            'generate a real key with: openssl rand -base64 48',
                    });
                }
            }),
        // Epic B.3 — master KEK rotation. When set, the old key is used
        // as a decrypt fallback for any ciphertext the new primary KEK
        // can't read. Encryption always uses DATA_ENCRYPTION_KEY
        // (primary). Remove this var ONCE the rotation job reports zero
        // remaining v1 rows under the previous key.
        DATA_ENCRYPTION_KEY_PREVIOUS: z.string().min(32).optional(),

        // #5071 — the key the DETERMINISTIC LOOKUP HASHES derive from.
        //
        // `hashForLookup` is an index, not a ciphertext: `User.emailHash` IS
        // the lookup key, so a changed HMAC key makes every sign-in miss and
        // there is no previous-key fallback to soften it. Deriving it from
        // DATA_ENCRYPTION_KEY meant the documented master-KEK rotation broke
        // every email-based login from the first request.
        //
        // Absent, it falls back to DATA_ENCRYPTION_KEY's material — the exact
        // previous derivation — so no deployment changes by upgrading. Set it
        // to the CURRENT DATA_ENCRYPTION_KEY value BEFORE a rotation and the
        // hashes are unchanged while the KEK is free to move. A DIFFERENT
        // value is valid but rewrites every hash, so it needs a backfill of
        // every *Hash column first.
        LOOKUP_HASH_KEY: z.string().min(32).optional(),
        DERIVED_SUBKEY_KEY: z.string().min(32).optional(),

        // Web Bot Auth (docs/ai-architecture/web-bot-auth.md Phase 1, D-L1-5):
        // ONE Ed25519 signing seed for the DEPLOYMENT, never per tenant — a
        // monitored vendor must not learn which customer monitors it. Both are
        // optional: absent, no key is built and the key directory at
        // /.well-known/http-message-signatures-directory answers 404. A 32-byte
        // seed as 64 hex characters (`openssl rand -hex 32`) or base64(url).
        // Refused at startup when malformed, equal to a DATA_ENCRYPTION_KEY
        // (a key reused across purposes spreads its compromise), the previous
        // equal to the current, or — in production — a published test seed.
        // PREVIOUS is published beside the current key during a rotation's
        // grace; unset it to end the grace. Cross-field values are read from
        // process.env directly, as the DATA_ENCRYPTION_KEY refinement does.
        WEB_BOT_AUTH_SIGNING_KEY: z
            .string()
            .optional()
            .superRefine((val, ctx) => {
                if (!val) return;
                const refusal = checkWebBotAuthSeed({
                    seed: val,
                    dataEncryptionKeys: [
                        process.env.DATA_ENCRYPTION_KEY,
                        process.env.DATA_ENCRYPTION_KEY_PREVIOUS,
                    ],
                    refusePublishedTestSeeds: process.env.NODE_ENV === 'production',
                });
                if (refusal) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: seedRefusalMessage('WEB_BOT_AUTH_SIGNING_KEY', refusal),
                    });
                }
            }),
        WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY: z
            .string()
            .optional()
            .superRefine((val, ctx) => {
                if (!val) return;
                const refusal = checkWebBotAuthSeed({
                    seed: val,
                    dataEncryptionKeys: [
                        process.env.DATA_ENCRYPTION_KEY,
                        process.env.DATA_ENCRYPTION_KEY_PREVIOUS,
                    ],
                    currentSigningKey: process.env.WEB_BOT_AUTH_SIGNING_KEY,
                    refusePublishedTestSeeds: process.env.NODE_ENV === 'production',
                });
                if (refusal) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: seedRefusalMessage('WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY', refusal),
                    });
                }
            }),

        // Security / CORS
        CORS_ALLOWED_ORIGINS: z.string().default(""),

        // SMTP / Email (all optional — when SMTP_HOST is absent, console sink is used)
        SMTP_HOST: z.string().optional(),
        SMTP_PORT: z.coerce.number().optional(),
        SMTP_USER: z.string().optional(),
        SMTP_PASS: z.string().optional(),
        // Optional, and deliberately WITHOUT a default. Nothing reads
        // `env.SMTP_FROM` — every consumer goes through
        // `deploymentSenderAddress()`, which reads `process.env` directly for
        // the bundling reason documented at lib/email/sender-identity.ts. A
        // default here was therefore a second copy of the sender address with
        // no consumer, free to drift from `UNCONFIGURED_SENDER`, in a system
        // whose whole point is that there is one address to set (#2296).
        SMTP_FROM: z.string().optional(),

        // Infleqt Audit (the AUDIT product edition) is served by the same
        // deployment on its own hosts. Comma-separated exact host names;
        // unset means the default in lib/edition/brand.ts. A host here only
        // picks the sign-in page's name and switches public sign-up off: what
        // a signed-in person may reach is the organization's edition.
        AUDIT_EDITION_HOSTS: z.string().optional(),
        // The host names the main product is served on besides the one in
        // APP_URL, comma-separated and exact (lib/http/own-hosts.ts); unset
        // means the default there. A sign-in, a passkey and a page's editing
        // connection then work on each of them, not only on APP_URL's.
        APP_HOSTS: z.string().optional(),
        // The address an audit-edition workspace's own email is sent from
        // when the workspace has saved none. Unset falls back to SMTP_FROM.
        // It must be an address the mail provider has verified.
        AUDIT_EDITION_SMTP_FROM: z.string().optional(),
        // The one address people write to for support (owner decision 867). Named, the
        // account menu, the sign-in and error pages and the product's own account emails
        // offer it; unset, none does. A link in the person's own mail program: nothing is
        // sent from here. Read through `src/lib/support/support-email.ts`.
        SUPPORT_EMAIL: emptyToUndefined(z.string().trim().email('SUPPORT_EMAIL must be one email address').optional()),
        // The page outside this server that says whether the product is up (owner decision
        // 870). Named, "Service status" stands wherever the support address does, emails
        // aside; unset, nowhere. A link: nothing is asked of that page from here.
        STATUS_PAGE_URL: emptyToUndefined(z.string().trim().refine(isPlainWebAddress, 'STATUS_PAGE_URL must be an https address with no account, query or fragment').optional()),

        // Stripe Billing
        STRIPE_SECRET_KEY: z.string().optional(),
        STRIPE_WEBHOOK_SECRET: z.string().optional(),
        STRIPE_PRICE_ID_PRO: z.string().optional(),
        STRIPE_PRICE_ID_ENTERPRISE: z.string().optional(),
        // A month's price of one seat of each module offer
        // (lib/billing/module-prices.ts). An offer without one is not sold by card.
        STRIPE_PRICE_ID_MODULE_CRM: z.string().optional(),
        STRIPE_PRICE_ID_MODULE_ERP: z.string().optional(),
        STRIPE_PRICE_ID_MODULE_BUSINESS: z.string().optional(),
        STRIPE_PRICE_ID_MODULE_PM: z.string().optional(),
        // The customer portal's settings for them: seats, change of offer, cancelling.
        STRIPE_PORTAL_CONFIGURATION_ID_MODULES: z.string().optional(),
        APP_URL: z.string().url().optional(),
        // The commit the running image was built from, baked in by the
        // Dockerfile from the publish workflow's build argument (#4477).
        // Unset outside a published image; read through `buildVersion()`.
        BUILD_SHA: z.string().optional(),

        // The DocumentParser seam's backend (ragflow.md Phase 1, D-L4-4: a
        // Docling-class parsing-only service run by the OPERATOR inside the
        // deployment). Operator config only — no tenant column reaches it, and
        // it is read only by src/lib/ai/parsing/index.ts (G6). http or https;
        // it must name an address INSIDE the deployment (RFC 1918, loopback,
        // IPv6 ULA; every resolved address — src/lib/ai/in-deployment-service.ts),
        // or every parse is refused. Absent (or empty) = no backend is
        // constructed and the deterministic paragraph stub parses text
        // documents only. A host OUTSIDE the deployment would be a
        // sub-processor (G2) — a register change, not a configuration change.
        DOC_PARSER_BASE_URL: emptyToUndefined(z.string().url().optional()),
        // Sent as `X-Api-Key` (docling-serve's DOCLING_SERVE_API_KEY). Optional.
        DOC_PARSER_API_KEY: emptyToUndefined(z.string().optional()),

        // AI Risk Assessment. 'stub' (default, no network/key) | 'anthropic'
        // (direct Claude API — reuses ANTHROPIC_API_KEY / ANTHROPIC_MODEL
        // below, the SAME credential as the posture summary) | 'openrouter' |
        // 'local'. 'anthropic' and 'openrouter' are EXTERNAL and are never
        // reached by a tenant with aiResidency=LOCAL_ONLY.
        AI_RISK_PROVIDER: z.string().default('stub'),
        AI_QUESTIONNAIRE_PROVIDER: z.string().default('stub'),
        OPENROUTER_API_KEY: z.string().optional(),
        OPENROUTER_MODEL: z.string().optional(),
        // Local / self-hosted AI gateway (AI sovereignty). Base URL of an
        // OpenAI-compatible endpoint (Ollama / vLLM / …); model name; optional
        // bearer. Used when AI_RISK_PROVIDER=local or a tenant sets
        // aiResidency=LOCAL_ONLY (a per-tenant override wins over these).
        AI_LOCAL_BASE_URL: z.string().optional(),
        AI_LOCAL_MODEL: z.string().optional(),
        AI_LOCAL_API_KEY: z.string().optional(),
        // Embeddings and reranking inside the deployment (Layer 4,
        // docs/ai-architecture/nemotron-retriever.md). OPERATOR config only —
        // no tenant column reaches these. Absent base URL = no provider is
        // constructed and every request is refused by name
        // (src/lib/ai/embeddings/select.ts). A base URL must name an address
        // INSIDE the deployment (RFC 1918, loopback, IPv6 ULA; every resolved
        // address; src/lib/ai/in-deployment-service.ts), or it is refused —
        // `inflect-local` is a residency claim. Read only by
        // src/lib/ai/embeddings/select.ts.
        // The model must be named exactly as the TEI process reports it
        // (`--model-id`): a result whose served model differs is refused. The
        // model, its dimension and its query/passage prefixes are
        // configuration, not code, until the Phase 0 benchmark decides them
        // (D-L4-3).
        AI_EMBED_LOCAL_BASE_URL: z.string().optional(),
        AI_EMBED_LOCAL_MODEL: z.string().optional(),
        AI_EMBED_LOCAL_DIMENSIONS: z.string().optional(),
        AI_EMBED_LOCAL_QUERY_PREFIX: z.string().optional(),
        AI_EMBED_LOCAL_PASSAGE_PREFIX: z.string().optional(),
        AI_RERANK_LOCAL_BASE_URL: z.string().optional(),
        AI_RERANK_LOCAL_MODEL: z.string().optional(),
        // NeMo Guardrails server for the AI guard's second provider (NeMo
        // Guardrails roadmap, Phase 1.4). Operator config only, never a tenant
        // setting. Unset or blank = the deterministic `patterns` provider alone,
        // and nothing else is constructed. Set = patterns + nemo, composed
        // worst-of; an unreachable or unusable server flags (never allows).
        // A server WE operate inside the deployment: http or https, and it must
        // resolve INSIDE the deployment (src/lib/ai/in-deployment-service.ts),
        // or every scan flags — a third party's host would be a sub-processor
        // change. Read only by src/app-layer/ai/guard/providers/registry.ts.
        AI_GUARD_NEMO_BASE_URL: z.string().optional(),
        // PII detector (docs/ai-architecture/presidio.md, Phase 1). The base
        // URL of the in-deployment Presidio analyzer — operator configuration,
        // never a tenant value (G6). Absent = no detector is constructed (G9).
        // A server WE operate inside the deployment: http or https, and it must
        // resolve INSIDE the deployment (src/lib/ai/in-deployment-service.ts),
        // or the detector is unmounted / every call fails — and the egress use
        // then BLOCKS for a tenant with redaction on. Read only by
        // src/lib/ai/pii/mount.ts.
        // The config hash names the recogniser configuration the deployed
        // service image was built from; the detector mounts only when a
        // committed record under evals/pii/records/ answered exactly it.
        AI_PII_BASE_URL: z.string().url().optional(),
        AI_PII_CONFIG_HASH: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
        AI_RISK_DAILY_QUOTA: z.string().optional(),
        AI_RISK_USER_RPM: z.string().optional(),
        // Global AI kill switch. 'false' disables EVERY AI feature
        // (risk suggestions, assistant, questionnaire autofill).
        AI_RISK_ENABLED: z.string().default('true'),
        AI_RISK_PLAN_REQUIRED: z.string().default(''),
        // Per-feature enable flags (GAP-2). Each defaults 'true' and is
        // ANDed with the global AI_RISK_ENABLED master switch, so an
        // operator can disable one feature without touching the others.
        AI_RISK_SUGGESTIONS_ENABLED: z.string().default('true'),
        AI_ASSISTANT_ENABLED: z.string().default('true'),
        // Who has the assistant through a module (Islestone module 6.4d). '1'
        // opens it in a workspace that holds PM, CRM or ERP and not the
        // compliance product, and to everyone who may write in the module;
        // anything else, and it is for whom it was: Editors and above
        // of a workspace that has the compliance product. More people share
        // the same AI_RISK_DAILY_QUOTA.
        AI_ASSISTANT_MODULE_ACCESS: z.enum(['0', '1']).optional(),
        // Whether a module may put its declared questions to the model
        // (Islestone module 7.9, docs/module-questions.md). '1' opens them;
        // anything else, and each is refused before a fact is read. They have
        // a daily number of their own, apart from AI_RISK_DAILY_QUOTA.
        AI_MODULE_QUESTIONS: z.enum(['0', '1']).optional(),
        AI_QUESTIONNAIRE_ENABLED: z.string().default('true'),

        // ─── Sandbox runtime (#3995) ───────────────────────────────────────
        // What THIS DEPLOY declared to a sandbox runtime, not what the runtime
        // is using: a v0.1.5 gateway exposes no configuration read API, so
        // these are the deploy's own record and nothing here is observed.
        // All optional, and their absence is the honest default — no sandbox
        // runtime is declared, which is what every environment says today.
        SANDBOX_RUNTIME_CONFIG_DIGEST: z.string().optional(),
        SANDBOX_RUNTIME_APPLIED_AT: z.string().optional(),
        // Comma-separated channel keys declared ON. An unknown key is a hard
        // error in the reader rather than an ignored token, because a silently
        // dropped channel name makes an incomplete list of where data can go
        // read exactly like a complete one.
        SANDBOX_RUNTIME_CHANNELS: z.string().optional(),
        /**
         * Base URL of the gateway's UNAUTHENTICATED health port — 5.6e (#4000).
         *
         * Absent means "no probe was attempted", which the admin page reports
         * differently from "did not answer": a deploy that never named a
         * gateway must not be shown as having an unreachable one.
         */
        /**
         * WHICH INSTANCE TO START, and where — 4.3 (#4562).
         *
         * Owner decision 2026-10-30: there is no start schedule, by design. The
         * $5/month cap is a runtime budget of ~45 hours, so a day with no scan
         * must cost nothing, and starting the machine is the CALLER's act. These
         * three name the instance that caller starts.
         *
         * All optional and empty-coerced for the same reason as the health URL
         * below: compose cannot omit a variable conditionally, so `"${VAR:-}"`
         * delivers an empty string, and a required-looking value that is `''`
         * would fail env validation and stop the container booting. Absent means
         * "this deploy does not start a gateway", which is every deploy today.
         *
         * Nothing here is a secret: a project, a zone and an instance name are
         * all visible to anybody with the console. The AUTHORITY to start it is
         * the service account's, which is why #4562 narrowed that to exactly
         * `instances.get`, `instances.start` and `zoneOperations.get`.
         */
        /**
         * THE gRPC ENDPOINT AND THE CLIENT IDENTITY — #4561.
         *
         * `host:port`, not a URL: the gateway's client-facing service is gRPC on
         * 17670 over the VPC, and it is a different port and a different
         * protocol from `SANDBOX_RUNTIME_HEALTH_URL`'s unauthenticated health
         * port. One variable cannot serve both.
         *
         * The three PEM paths are FILES, not contents. Owner decision
         * 2026-10-30: the client key reaches the app VM as a root-owned `0400`
         * file delivered out of band — chosen over a PEM in this env file,
         * which would make the key process-wide and visible to anything that
         * dumps the environment or ships a crash report. So these name a path
         * and never a secret, and the env file stays safe to read.
         *
         * All four empty-coerced and optional. Absent means this deploy has no
         * client identity and the transport is not constructed — which is every
         * deploy today, and is why the refusing default stays load-bearing.
         */
        SANDBOX_RUNTIME_GATEWAY_ENDPOINT: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_CA_CERT_PATH: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_CLIENT_CERT_PATH: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_CLIENT_KEY_PATH: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_GATEWAY_PROJECT: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_GATEWAY_ZONE: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_GATEWAY_INSTANCE: emptyToUndefined(z.string().optional()),
        SANDBOX_RUNTIME_HEALTH_URL: z.preprocess(
            /*
                AN EMPTY VALUE MEANS ABSENT — #4564, and this coercion is load
                bearing rather than tidy.

                `z.string().url().optional()` accepts `undefined` and REJECTS
                `''` with "Invalid URL". Compose has no way to omit a variable
                conditionally: `"${VAR:-}"` passes an empty string, which is how
                every other optional value in this stack is defaulted. So
                without this, a deploy that simply did not name a gateway would
                hand the app an empty string, fail env validation, and the
                container would not start — a working state turned into an
                outage by a variable nobody set.

                Proven before writing it: `''` fails this schema, `undefined`
                passes. The same hazard exists for the other optional URL vars
                here (DIRECT_DATABASE_URL, DATABASE_READ_URL,
                UPSTASH_REDIS_REST_URL, APP_URL) and is left alone — none is
                defaulted empty by this stack today, and widening the coercion
                to variables this change does not touch could alter behaviour a
                live deploy depends on.
            */
            (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
            z.string().url().optional(),
        ),
        // `z.enum(['0','1'])` and NOT `z.coerce.boolean()`, which maps the
        // string "false" to TRUE. Matches RATE_LIMIT_ENABLED above.
        SANDBOX_EXECUTION_ENABLED: z.enum(['0', '1']).optional(),

        // The operator's half of the agent DRIVER gate. OPT-IN, and
        // deliberately the opposite default to the AI_*_ENABLED flags above:
        // those govern features this repo implements and are read as "not
        // disabled", while this one governs whether an EXTERNAL agent runtime
        // executes a run, so it is read as "not enabled". Unset means static.
        //
        // A plain string rather than z.enum(['0','1']) because the parser in
        // `src/lib/agentic/agent-driver.ts` accepts '1' and 'true' and rejects
        // everything else — and a schema that 500s the whole process on
        // AGENT_DRIVER_FLUE=yes would turn a typo in a feature flag into an
        // outage. The strictness belongs at the read, where the answer is
        // "off", not at boot, where the answer is "nothing starts".
        AGENT_DRIVER_FLUE: z.string().optional(),
        // The Tool Runner engine's own switch (Step 2b of
        // docs/claude-tool-runner-design.md). It answers for this engine only.
        // THREE STATES since #4557 (`readDeploymentSwitch`): '1'/'true' make the
        // engine available to every workspace; any other set value, '0'
        // included, makes it unavailable to every workspace; UNSET leaves it to
        // each workspace's organization (`Organization.agentToolRunnerEnabled`,
        // set on the org Settings page), and a workspace with no organization
        // stays off. A workspace owner still chooses the engine.
        AGENT_DRIVER_TOOL_RUNNER: z.string().optional(),
        // The vector store's backend (Layer 4; D-L4-1, pgvector first). Only the
        // exact value 'pgvector' turns it on; unset or anything else is OFF and
        // constructs nothing (`getVectorRepository()` returns null). A plain
        // string for the reason AGENT_DRIVER_FLUE above carries: a typo is "off",
        // never a process that will not boot. Set it ONLY once the database
        // runs the postgres-pgvector image and migration
        // 20261115190000_knowledge_vector_store has run (vector store Phase 1,
        // docs/ai-architecture/weaviate.md); until then the backend refuses
        // PGVECTOR_NOT_INSTALLED on every call.
        VECTOR_STORE_BACKEND: z.string().optional(),
        // THE AGENT BEHAVIOUR FINGERPRINT (Morpheus roadmap Phase 1, D-L1-3) —
        // OFF BY DEFAULT, two keys (G9). The nightly `agent-fingerprint` job
        // scores a tenant only when this is '1'/'true' AND the tenant's slug is
        // named in AGENT_BEHAVIOUR_DETECTOR_TENANTS (comma-separated). Any other
        // value of either is off. Read through `behaviourDetectorDecisionFor`
        // in src/lib/agentic/behaviour-detector-switch.ts, never directly.
        AGENT_BEHAVIOUR_DETECTOR: z.string().optional(),
        AGENT_BEHAVIOUR_DETECTOR_TENANTS: z.string().optional(),
        // Threshold B of the same detector LATCHES the agent's existing circuit
        // breaker with reason BEHAVIOUR_ANOMALY. That stops an agent with no
        // human in the loop, so it is a third, separate key: only '1'/'true'
        // turns it on, and without it threshold B raises the finding only.
        AGENT_BEHAVIOUR_DETECTOR_LATCH: z.string().optional(),
        // How many agent runs may be at work at once in a workspace whose
        // administrator set no number of their own (launch gate H7). Unset: 2
        // (`DEFAULT_CONCURRENT_RUNS`, src/lib/agentic/run-concurrency.ts). A
        // workspace's own number wins, also a higher one. No 0: a workspace is
        // stopped by its own setting or a kill switch, never by a default.
        AGENT_DEFAULT_CONCURRENT_RUNS: emptyToUndefined(z.coerce.number().int().min(1).max(MAX_CONCURRENCY_CAP).optional()),
        // RUNS STARTED BY A PERSON IN A BROWSER (#3868 step 2) — opt-in.
        //
        // Every Flue run today is started by a job, a credential or an
        // automation rule. This admits a fourth starter: a signed-in person
        // asking a question, answered by the agent their tenant designated.
        // ADR 0004 settled the authority half — a session is its own principal,
        // so the answer can never reach data the asker could not reach through
        // the UI — and this flag is whether that path exists on a deployment.
        //
        // A plain string for the reason `AGENT_DRIVER_FLUE` above carries, and
        // read through the SAME `flueEnvEnabled`: '1' and 'true' are on,
        // everything else is off, so a typo in a feature flag is "off" rather
        // than a process that will not boot. One parser, not a second one that
        // can disagree with it about `AGENT_INTERACTIVE_RUNS=yes`.
        //
        // OFF IS NOT THE ONLY GATE, and the pairing is deliberate — the same
        // one `A2A_HOST_CONSUMERS` below makes. This flag crosses a DEPLOYMENT;
        // the tenant's half crosses a TENANT, and is
        // `TenantSecuritySettings.interactiveAgentId`. Note the tenant's opt-in
        // IS the designation rather than a boolean beside it: there is no
        // meaningful "enabled but no agent named", because the agent is what
        // answers. A separate boolean would add a second state that can
        // disagree with the id, and the disagreement would decide whether
        // somebody's question is answered.
        AGENT_INTERACTIVE_RUNS: z.string().optional(),
        // THE AGENT PROFILE SURFACE (Step 1a of docs/claude-agent-sdk-design.md,
        // #4143) — opt-in. Profiles are what a customer writes for their agent:
        // instructions, tools, skills, a model tier. With this off, every
        // profile route answers 404 and a profile run key is refused at
        // admission, so the tables exist and nothing reaches them.
        //
        // THREE STATES since #4557 (`readDeploymentSwitch`): '1'/'true' open the
        // surface to every workspace; any other set value, '0' included, closes
        // it to every workspace not named below — a typo is a veto, not a
        // process that will not boot; UNSET leaves it to each workspace's
        // organization (`Organization.agentProfilesEnabled`), and a workspace
        // with no organization stays closed.
        AGENT_PROFILES: z.string().optional(),
        // The same surface, opened to named tenants only (Step 1H, #4145; owner
        // decision 2026-10-26): comma-separated tenant slugs. It lets one
        // proving tenant author and approve a profile in production while every
        // other tenant still has no Behaviour tab and a 404 on every profile
        // route. `AGENT_PROFILES` on opens the surface to every tenant whatever
        // this says, and a named tenant stays open past `AGENT_PROFILES=0`.
        // Read through `agentProfilesDecisionFor`.
        AGENT_PROFILES_TENANTS: z.string().optional(),
        // INFLECT BUSINESS MODULE PREVIEW (P01.1, U19 decided 2026-12-12):
        // comma-separated tenant slugs the release flag names for CRM / ERP / PM.
        // Since P02.1 a named workspace still holds a module only when its
        // organization holds a live grant and it has not opted out. Unset names
        // nobody, so CRM and ERP stay closed to every workspace in production
        // until the operator names an internal one. Read only through
        // `moduleFlagAdmits` (`src/lib/modules/tenant-modules.ts`).
        MODULE_PREVIEW_CRM_TENANTS: z.string().optional(),
        MODULE_PREVIEW_ERP_TENANTS: z.string().optional(),
        MODULE_PREVIEW_PM_TENANTS: z.string().optional(),
        // MANAGED AGENTS IN THE CUSTOMER'S OWN ANTHROPIC WORKSPACE — the
        // operator's OVERRIDE of a switch each workspace decides (#5964, owner
        // decisions 2026-11-25). Three states, as AGENT_PROFILES and
        // AGENT_DRIVER_TOOL_RUNNER: unset leaves it to each workspace's owner
        // (Admin → AI features; production), '1'/'true' turns the engine on
        // for every workspace, any other value turns it off for every
        // workspace. Off, the workspace's Anthropic workspace card is hidden,
        // a save or Test of it is refused, and no Managed Agents run starts or
        // continues. Read only through `managedAgentsDecisionFor`
        // (src/lib/agentic/agent-switches-policy.ts); a guard refuses any
        // other read.
        AGENT_MANAGED_AGENTS: z.string().optional(),
        // INFLECT'S OWN ANTHROPIC WORKSPACE FOR HOSTED MANAGED AGENTS (Step 6b
        // of docs/claude-managed-agents-design.md, shape MA-C1). One pair per
        // deployment: production and staging never share a workspace or a key.
        // Unset, the deployment never offers hosting, which is the self-hosted
        // case. Set, it still offers nothing while the source constant
        // HOSTED_MANAGED_AGENTS_ACTIVE is false
        // (src/lib/agentic/managed-agents/hosted-activation.ts): that constant
        // is checked BEFORE either variable is read, by the one reader,
        // `inflectHostedWorkspace` (src/lib/agentic/managed-agents/workspace.ts).
        // The key is a secret; the workspace id (`wrkspc_…`) is not.
        AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID: z.string().trim().optional(),
        AGENT_MANAGED_AGENTS_HOSTED_API_KEY: z.string().trim().optional(),
        // AGENT CODE EXECUTION — the operator's OVERRIDE of a switch each
        // workspace decides (Step 4 of docs/agent-code-execution-design.md).
        // Three states, as AGENT_MANAGED_AGENTS: unset leaves it to each
        // workspace's owner (Admin → AI features), '1'/'true' turns it on for
        // every workspace, any other value turns it off for every workspace.
        // Off, no agent may be granted `run_code`, no profile version naming
        // it saves, is approved or starts, and every call is refused. Read
        // only through `codeExecutionDecisionFor`
        // (src/lib/agentic/agent-switches-policy.ts); a guard refuses any
        // other read. The brake `CODE_EXECUTION_ACTIVE` still refuses every
        // call until Step 6, whatever this says.
        AGENT_CODE_EXECUTION: z.string().optional(),
        // AUTOMATION RULES FROM WEB EVENTS (owner decision 2026-11-13) — opt-in.
        // Until #5541 no automation event emitted in the web process ever
        // reached the queue, so no rule fired from a task, risk or control
        // created through the UI or the API; worker-emitted events fired all
        // along. '1'/'true' dispatch web events; unset or anything else keeps
        // holding them back. Turning it on wakes every ENABLED rule for new web
        // events, with no replay. The worker never reads it. Read through
        // `automationWebEventsEnabled` (app-layer/automation/web-events-switch.ts).
        AUTOMATION_WEB_EVENTS_ENABLED: z.string().optional(),
        // A second BullMQ queue for the jobs named crm-… and erp-… (Inflect
        // Business P27), off by default. '1'/'true' sends new ones there; unset
        // or anything else keeps the one queue. WORKER_QUEUE says which queue a
        // worker serves; unset, it serves every queue in use. The order of
        // turning them on and off is in docs/deployment.md. Read through
        // app-layer/jobs/queue-routing.ts.
        MODULE_JOB_QUEUE_ENABLED: z.string().optional(),
        WORKER_QUEUE: z.enum(['main', 'modules', 'all']).optional(),
        // The organization settings page's "Evaluations" card (owner decisions
        // 2026-11-12): every organization shows it to its org admins by
        // default; this is the OPT-OUT list, comma-separated organization slugs
        // that do not. Unset or empty hides it nowhere. The card describes the
        // garak and Inspect CI nightlies, which this deployment cannot read, so
        // it is static content and this list is the only thing an operator sets.
        // Read only by the org settings page, through `evalsCardVisible`.
        EVALS_CARD_HIDDEN_ORG_SLUGS: z.string().optional(),
        // The evaluation nightlies' switches (owner decision 2026-11-27). The
        // OPERATOR organizations, comma-separated slugs, whose ORG_OWNERs may
        // turn a nightly on or off on the card. Unset or empty: nobody can.
        // The same list names whose workspaces are shown the Ragas figures on
        // /agents/reports. Read by `usecases/eval-nightly-switches.ts` and
        // `lib/evals/eval-operator-workspace.ts`.
        EVALS_SWITCH_ORG_SLUGS: z.string().optional(),
        // The bearer token the three nightly workflows present to
        // `GET /api/evals/nightly-switches` (the same value is the GitHub
        // secret EVALS_SWITCH_READ_TOKEN). Unset, or under 32 characters: the
        // endpoint answers 503 and every scheduled nightly stays off. A plain
        // optional string rather than `.min(32)`, so a short value disables
        // the one endpoint instead of failing the deployment's boot.
        EVALS_SWITCH_READ_TOKEN: z.string().optional(),
        // A2A HOST CONSUMERS (#3861) — admits a host that calls Inflect as a
        // CLIENT rather than as a peer agent: no card to pin, no Ed25519 key,
        // an OAuth2 bearer instead of a signed receipt.
        //
        // A plain string for the reason above it: the read accepts '1' and
        // 'true' via `flueEnvEnabled` and treats everything else as off, so a
        // typo in a feature flag is "off" rather than a boot failure.
        //
        // OFF IS NOT THE ONLY GATE. A tenant must also turn it on, and both
        // default off, because this flag crosses a deployment and the setting
        // crosses a tenant — one deployment serving tenants that have made
        // different decisions about admitting a third-party host is the normal
        // case, not an edge one. See ADR 0003: the receipt guarantee is WEAKER
        // on this path, so the tenant that bears that has to choose it.
        A2A_HOST_CONSUMERS: z.string().optional(),
        // The HS256 secret the host-consumer access token is signed with
        // (#3861, owner decision 2026-10-20: a stateless token, not a stored
        // one). Optional at BOOT and refused at USE: `mintHostConsumerToken`
        // and `verifyHostConsumerToken` both return
        // `TOKEN_SECRET_NOT_CONFIGURED` rather than signing or accepting
        // anything unsigned.
        //
        // Optional rather than required-when-the-flag-is-on because a schema
        // that 500s the process on a missing feature secret turns a
        // misconfigured OPTIONAL integration into a whole-deployment outage —
        // the same reasoning `AGENT_DRIVER_FLUE` above carries. The strictness
        // belongs at the read, where the answer is "this integration refuses",
        // not at boot, where it is "nothing starts".
        A2A_HOST_CONSUMER_TOKEN_SECRET: z.string().optional(),
        // THE A2A gRPC LISTENER (#6124, owner decision 2026-12-06: its own
        // container). `A2A_GRPC_PORT` is the port the `a2a-grpc` service
        // listens on inside the compose network (plaintext HTTP/2; Caddy
        // terminates TLS and proxies `/lf.a2a.v1.A2AService/*` to it over
        // h2c). `A2A_GRPC_INTERFACE` is read by the WEB tier: '1'/'true' makes
        // the v1.0 card name the GRPC interface, so it is set only where the
        // listener and its proxy route exist. A plain string read through
        // `flueEnvEnabled`, as `A2A_HOST_CONSUMERS` is: a typo is "off".
        A2A_GRPC_PORT: z.string().regex(/^\d{2,5}$/).optional(),
        A2A_GRPC_INTERFACE: z.string().optional(),
        // THE PM COLLABORATION SERVER (Islestone module A25; Islestone's
        // decisions 357 to 361), its own container, `collab`.
        // `COLLAB_PORT` is the WebSocket port Caddy routes `/collab` to and
        // `COLLAB_INTERNAL_PORT` the private one (the app's signed writes and
        // the healthcheck), which nothing routes. `COLLAB_INTERNAL_URL` is
        // where the app and the worker reach that private port; unset, a
        // server-side write of a page's content answers 503. A browser that
        // cannot reach the server shows the page read only.
        COLLAB_PORT: z.string().regex(/^\d{2,5}$/).optional(),
        COLLAB_INTERNAL_PORT: z.string().regex(/^\d{2,5}$/).optional(),
        COLLAB_INTERNAL_URL: z.string().url().optional(),
        // The model the Flue agent runtime's EXTERNAL provider names, and the
        // default `npm run skills:evaluate` records skills against (owner
        // decision, 2026-10-18). Its own variable on purpose: the agent
        // runtime runs on Sonnet while the compliance-posture summary and the
        // AI risk suggestions keep ANTHROPIC_MODEL below. The credential and
        // workspace stay shared (ANTHROPIC_API_KEY / ANTHROPIC_WORKSPACE_ID):
        // one key to rotate, two model pins. A LOCAL_ONLY tenant's run never
        // reads it — that route is AI_LOCAL_MODEL.
        AGENT_FLUE_MODEL: z.string().default(AGENT_FLUE_MODEL_DEFAULT),
        // The WORKER role's model (D-L3-1, 2026-11-11): the model a Flue run's
        // subagents run on, on the same EXTERNAL provider and key as
        // AGENT_FLUE_MODEL — so it must be a model that provider serves, and
        // no new sub-processor is involved. UNSET means the worker runs on the
        // supervisor's model (`worker_fallback`), which is today's behaviour
        // exactly. A LOCAL_ONLY tenant's run never reads it: both roles take
        // the local route or are refused. See
        // src/lib/agentic/flue/model-selection.ts and
        // docs/ai-architecture/nemotron-reasoning.md Phase 1.
        AGENT_FLUE_WORKER_MODEL: z.string().optional(),
        // The models the Tool Runner engine runs an agent profile's two tiers
        // on (Step 2a, docs/claude-tool-runner-design.md). A profile names a
        // TIER, never a model id, so these two are the deployment's whole
        // choice. Unset, `toolRunnerModelFor` in
        // src/lib/agentic/tool-runner/client.ts uses its defaults (balanced:
        // claude-sonnet-5-5, deep: claude-opus-5-5); the defaults live there
        // and only there. Same key and workspace as the rest of the Anthropic
        // callers; a LOCAL_ONLY tenant is refused before either is read.
        AGENT_TOOL_RUNNER_MODEL_BALANCED: z.string().optional(),
        AGENT_TOOL_RUNNER_MODEL_DEEP: z.string().optional(),

        // AI Compliance-Posture Summary (dashboard hero, daily cron).
        // 'stub' (default) is fully functional with zero config; 'anthropic'
        // / 'openrouter' opt in to a real LLM narrative (keys below).
        AI_POSTURE_PROVIDER: z.string().default('stub'),
        // Direct Claude API. SHARED by two features — used when
        // AI_POSTURE_PROVIDER=anthropic (aggregate posture metrics) and/or
        // AI_RISK_PROVIDER=anthropic (risk-suggestion prompt text). One key to
        // rotate, one spend line, one model pin for the two of them. The Flue
        // agent runtime uses the same key with its own pin, AGENT_FLUE_MODEL
        // above. The payloads differ in sensitivity — see
        // docs/sub-processors.md before enabling any of them.
        ANTHROPIC_API_KEY: z.string().optional(),
        ANTHROPIC_MODEL: z.string().default('claude-haiku-4-5'),
        // The workspace an ORGANISATION-level ANTHROPIC_API_KEY's requests
        // belong to (`wrkspc_...`). An identifier, not a secret, and optional
        // in every environment: a key created inside a workspace needs nothing
        // here. An organisation-level key is refused with HTTP 400 unless each
        // request carries `anthropic-workspace-id`, so when this is set every
        // Anthropic caller — the posture summary, risk suggestions and the
        // Flue runtime's external provider — sends it, via
        // `anthropicWorkspaceHeaders` in src/lib/ai/anthropic-workspace.ts.
        // Unset, their requests are unchanged.
        ANTHROPIC_WORKSPACE_ID: z.string().trim().optional(),
        // Read ONLY to refuse. `@anthropic-ai/sdk` merges this variable into
        // every request a client makes, and no constructor option turns that
        // off, so a header set here (a beta flag that stores conversations,
        // say) would ride on every Tool Runner run without a line of code
        // saying so. While it is set, `clientForRun` refuses with
        // SDK_AMBIENT_HEADERS_SET instead of building a client. Leave unset.
        ANTHROPIC_CUSTOM_HEADERS: z.string().optional(),

        // ── Legacy-access decision models (Step 6b) ──────────────────────
        // Jev — TypeSafe AI's hosted System One model. The EXTERNAL path for
        // legacy identity adjudication. The HOST is a code constant in
        // src/app-layer/ai/identity-match/jev-provider.ts; only the key is
        // configuration, so no env var can redirect where this provider posts.
        // TYPESAFE IS WITHDRAWN as a sub-processor (2026-10-14), and
        // TYPESAFE_SUBPROCESSOR_ACTIVE is `false`. SETTING THIS KEY ACHIEVES
        // NOTHING: `getDecisionProvider` returns the local provider or the stub
        // for every mode, so no tenant path can reach Jev whatever the column
        // says. The key is kept declared rather than deleted so a deployment
        // that still carries it fails validation nowhere — but it is inert.
        //
        // It was briefly LIVE: active from 2026-10-11 (#3409) to 2026-10-14,
        // during which the path was reachable and produced ZERO verdicts
        // (`LegacyMatchVerdict` = 0 rows in production), because no evaluation
        // record was ever committed and the gate refuses `NO_EVALUATION`.
        //
        // This comment said the opposite until 2026-10-13, for two days after
        // activation: "TypeSafe is a PROPOSED, INACTIVE sub-processor ... so
        // setting this key does NOT make the provider reachable for tenant
        // work". Every clause of that was true when written and false when
        // read, which is the failure mode a safety argument has — it does not
        // break, it expires. Guarded now by
        // `tests/guardrails/sub-processor-record-agrees-with-code.test.ts`.
        TYPESAFE_API_KEY: z.string().optional(),

        // ── Private-address egress allowlist, SELF-HOSTED ONLY (#3328) ──
        //
        // Comma-separated CIDRs this deployment may reach despite `safeFetch`
        // refusing private space. The design
        // (`docs/legacy-access-recertification-design.md`) specifies it as
        // deployment-level and NEVER tenant-configurable, and that is why it
        // lives here: there is no tenant column, admin form or API that
        // reaches it, so widening it is a deployment change rather than
        // something an `admin.manage` holder can do.
        //
        // Inert unless `getBillingMode() === 'SELFHOSTED'`, and cloud metadata
        // (169.254/16, fe80::/10) and loopback (127/8, ::1, 0/8, ::) stay
        // refused INSIDE it — `0.0.0.0/0` here still cannot reach
        // 169.254.169.254. See `@/lib/security/egress-allowlist`.
        //
        // Validated for SHAPE here so a typo fails at startup rather than as
        // a refused fetch hours later. The runtime parser independently drops
        // anything unparseable, which fails closed.
        EGRESS_PRIVATE_CIDR_ALLOWLIST: z
            .string()
            .optional()
            .refine(
                (v) =>
                    v === undefined
                    || v
                        .split(",")
                        .map((e) => e.trim())
                        .filter(Boolean)
                        .every((e) => parseCidr(e) !== null),
                {
                    message:
                        "EGRESS_PRIVATE_CIDR_ALLOWLIST must be a comma-separated list of CIDRs, "
                        + "e.g. '10.0.0.0/8,192.168.0.0/16' or 'fd00::/8'",
                },
            ),

        // Audit stream delivery retry (Epic E.2)
        // '0' disables retry (single POST); anything else (or unset) keeps retry on.
        // Kill-switch for debugging a misbehaving SIEM without redeploy.
        AUDIT_STREAM_RETRY_ENABLED: z.string().optional(),
        /**
         * Kill-switch for the fail-CLOSED decrypt posture. Set to '0' to make
         * a genuine decrypt failure (a DEK resolved, AES-GCM still rejected)
         * fall back to passing the ciphertext through, as it did before.
         *
         * Exists because the failure it guards is a whole-page 500 for one
         * corrupt row: an operator hitting that at 3am needs a lever that is
         * not a redeploy. Leave unset in normal operation.
         */
        ENCRYPTION_DECRYPT_FAIL_CLOSED: z.string().optional(),

        // Continuous vendor monitoring (vendor-monitoring job).
        // VENDOR_MONITOR_ENABLED='0' disables the daily sweep. The provider
        // vars pick the signal source — default 'stub' is deterministic +
        // network-free (CI-safe); 'hibp-domain' / 'header-grade' hit the real
        // free public feeds. Anything else falls back to the stub.
        VENDOR_MONITOR_ENABLED: z.enum(['0', '1']).optional(),
        VENDOR_MONITOR_BREACH_PROVIDER: z.string().default('stub'),
        VENDOR_MONITOR_TLS_PROVIDER: z.string().default('stub'),

        // NVD CVE ingestion (vuln integration).
        // NVD_SYNC_ENABLED='0' disables the daily nvd-cve-sync job — for
        // air-gapped deployments that cannot reach services.nvd.nist.gov.
        // Anything else (or unset) keeps it on.
        NVD_SYNC_ENABLED: z.enum(['0', '1']).optional(),

        // The PM module's public intake forms (Islestone module A9b; its
        // decision 86): '1' opens them, '0' closes them, unset closes them in
        // production and opens them elsewhere. Closed, every public form page,
        // its submit and the confirmation link answer the one 404 an unknown
        // form answers, and no form can be made public.
        PM_INTAKE_PUBLIC_FORMS: z.enum(['0', '1']).optional(),

        // The PM module's public links (Islestone module 8.4e): '1' opens
        // them, '0' closes them, unset closes them in production and opens
        // them elsewhere. Closed, every address answers the one 404 a wrong
        // one answers, no link can be made, and no page speaks of them.
        PM_PUBLIC_LINKS: z.enum(['0', '1']).optional(),

        // Guests of the PM module's projects (Islestone module 8.4g): '1' opens
        // them, '0' closes them, unset closes them in production and opens them
        // elsewhere. Closed, nobody can be invited, no invitation of a guest
        // can be used, and a guest who is there sees no project.
        PM_PROJECT_GUESTS: z.enum(['0', '1']).optional(),

        // The PM module's inbound email (Islestone module A9c; its decisions
        // 120 to 123): '1' opens it, '0' closes it, unset closes it in
        // production and opens it elsewhere. Closed, the webhook answers 200
        // and reads nothing, and no project's address can be turned on.
        // Production refuses '1' without the two Resend values below
        // (`src/lib/security/startup-pm-intake-email-check.ts`, which the
        // web and worker startups ask again).
        PM_INTAKE_EMAIL: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmIntakeEmail({ ...process.env, PM_INTAKE_EMAIL: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),
        // The PM module's comments by email (Islestone module A38a): '1' opens
        // them, anything else keeps them closed, in every environment. Closed,
        // no email about a comment carries its text or a reply address, and the
        // webhook stores nothing for one. Independent of PM_INTAKE_EMAIL, whose
        // webhook, domain, authserv-id and Resend values it shares; production
        // refuses '1' without them, by the same check.
        PM_EMAIL_COMMENTS: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmIntakeEmail({ ...process.env, PM_INTAKE_EMAIL: undefined, PM_EMAIL_COMMENTS: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),
        // The domain of every project's intake address, whose MX record names
        // the provider's receiving servers. Unset: in.islestone.cloud.
        PM_INTAKE_EMAIL_DOMAIN: emptyToUndefined(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i, 'PM_INTAKE_EMAIL_DOMAIN must be a domain name').optional()),
        // The authserv-id of the receiving server whose
        // `Authentication-Results` header is believed. Unset, no sender is
        // ever verified: requests arrive, none is acknowledged.
        PM_INTAKE_EMAIL_AUTHSERV_ID: emptyToUndefined(z.string().optional()),
        // Resend: the key that retrieves a received email, and the webhook's
        // signing secret (`whsec_…`).
        PM_RESEND_API_KEY: emptyToUndefined(z.string().optional()),
        PM_RESEND_WEBHOOK_SECRET: emptyToUndefined(z.string().optional()),

        // The PM module's calendar sync (Islestone module A18; its decisions
        // 234 and 236): '1' opens it, anything else keeps it closed, in every
        // environment. Closed, its routes are a 404, no job runs, nothing is
        // enqueued and no calendar provider is called. Open, a workspace still
        // has to turn it on and each member connects their own calendar, with
        // the sign-in apps above. Production refuses '1' without one complete
        // pair (`src/lib/security/startup-pm-calendar-sync-check.ts`, which the
        // web and worker startups ask again).
        PM_CALENDAR_SYNC: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmCalendarSync({ ...process.env, PM_CALENDAR_SYNC: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),

        // Slack in the PM module (Islestone module A38b): '1' opens it, anything
        // else keeps it closed, in every environment. Closed, or without the four
        // values of the operator's own Slack app, its routes are a 404, its
        // receiver reads nothing and Slack is never called. Open, whoever manages
        // a workspace's integrations still has to connect it. Production refuses
        // '1' without the four (`src/lib/security/startup-pm-slack-check.ts`,
        // which the web and worker startups ask again).
        PM_SLACK: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmSlack({ ...process.env, PM_SLACK: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),
        PM_SLACK_APP_ID: emptyToUndefined(z.string().regex(/^A[A-Z0-9]{2,30}$/, 'PM_SLACK_APP_ID is the A… id Slack shows for the app').optional()),
        PM_SLACK_CLIENT_ID: emptyToUndefined(z.string().optional()),
        PM_SLACK_CLIENT_SECRET: emptyToUndefined(z.string().optional()),
        PM_SLACK_SIGNING_SECRET: emptyToUndefined(z.string().optional()),

        // The PM module's files (Islestone module A31): '1' opens uploads and
        // attachments, anything else keeps them closed, in every environment.
        // Closed, the routes are a 404 and no job runs. The store and the
        // scanner are the ones above (STORAGE_PROVIDER, CLAMAV_HOST);
        // PM_FILE_UPLOAD_STAGING_PATH is a directory the app and the worker
        // SHARE, where an upload's chunks wait for the malware check.
        // Production refuses '1' without all three
        // (`src/lib/security/startup-pm-files-check.ts`, which the web and
        // worker startups ask again).
        PM_FILES: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmFiles({ ...process.env, PM_FILES: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),
        PM_FILE_UPLOAD_STAGING_PATH: emptyToUndefined(z.string().optional()),
        // The PM module's imports (Islestone module A39; its decision 719): '1'
        // opens them, anything else keeps them closed, in every environment.
        // Closed, the routes are a 404 and a running import waits where it is.
        // An uploaded CSV file waits for its dry run in the staging directory
        // above, so production refuses '1' without it
        // (`src/lib/security/startup-pm-imports-check.ts`, which the web and
        // worker startups ask again).
        PM_IMPORTS: z
            .enum(['0', '1'])
            .optional()
            .superRefine((val, ctx) => {
                const check = checkProductionPmImports({ ...process.env, PM_IMPORTS: val });
                if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
            }),
        // Jira Cloud beside CSV files (Islestone module A39d): '1' opens it
        // while PM_IMPORTS is open. Production refuses it without PM_FILES=1
        // (the check above): attachments go through the files' store and check.
        PM_IMPORT_JIRA: z.enum(['0', '1']).optional(),
        // Linear beside them (Islestone module A40a), on the same terms.
        PM_IMPORT_LINEAR: z.enum(['0', '1']).optional(),
        // The PM module's texts in the knowledge store (Islestone module 6.5b1):
        // '1' lets the index run read work items, pages and comments of a
        // workspace that holds the module; anything else, and nothing of the
        // module's is read for the index or embedded. It needs the store and
        // the embedding service beside it (VECTOR_STORE_BACKEND,
        // AI_EMBED_LOCAL_*): without them a run names what is missing.
        PM_KNOWLEDGE: z.enum(['0', '1']).optional(),
        // Sending the PM module's status reports (Islestone module 7.4c): '1'
        // sends a filed report to its recipient list and lets the schedule start
        // each period's draft; anything else, and neither happens and the pages
        // say so. Both write notification types the release before this one cannot
        // read, so it is opened only once this release runs in every container
        // (`docs/deployment.md`).
        PM_STATUS_REPORT_SENDING: z.enum(['0', '1']).optional(),
        // Taking a workspace's project data away in one piece (Islestone module
        // 8.3a): '1' opens "Export everything" in the PM module's settings and the
        // module's records in the owner's export (admin/modules); anything else, and
        // neither is there. The job it queues is new, so it is opened only once
        // this release runs in every container (`docs/deployment.md`).
        PM_WORKSPACE_EXPORT: z.enum(['0', '1']).optional(),
        // The address "Send feedback" opens in the PM module (Islestone module
        // 9.1): a public form, the operator's own or another's. Unset, there is no
        // button. A link in the person's browser: this deployment calls it never
        // and adds nothing to it, so an address that carries a query, a fragment
        // or an account is refused (`src/lib/security/plain-web-address.ts`).
        PM_FEEDBACK_FORM_URL: emptyToUndefined(z.string().refine(isPlainWebAddress, 'PM_FEEDBACK_FORM_URL must be an https address with no account, query or fragment').optional()),
        // The deployment's ceilings: a workspace may lower its own limits,
        // never raise them past these. Unset: 100 MB a file (clamd's own
        // stream limit, so never set it higher than that) and 10 GB a workspace.
        PM_FILE_MAX_BYTES: emptyToUndefined(z.coerce.number().int().min(1).optional()),
        PM_FILE_WORKSPACE_MAX_BYTES: emptyToUndefined(z.coerce.number().int().min(1).optional()),

        // Optional NVD API key. Without it NVD throttles to ~5 req / 30s;
        // with it, ~50 req / 30s. The sync paces itself to respect both.
        NVD_API_KEY: z.string().optional(),

        // Epic 1, PR 2 — Platform-admin API key.
        // Optional platform-scoped secret for the tenant-creation endpoint
        // (POST /api/admin/tenants). Keep out of tenant env — inject via
        // orchestrator or secret-manager only. When unset, the endpoint
        // returns 503 "Platform admin API not configured".
        PLATFORM_ADMIN_API_KEY: z.string().min(32).optional(),

        // R-4: zero-downtime rotation. During key swap, set this to the
        // OUTGOING key alongside the new PLATFORM_ADMIN_API_KEY. The
        // verifier accepts either; once you've confirmed callers use the
        // new key, drop this from env. Same shape as
        // DATA_ENCRYPTION_KEY_PREVIOUS.
        PLATFORM_ADMIN_API_KEY_PREVIOUS: z.string().min(32).optional(),

        // Local zone for task-due deadline notifications — sets BOTH the
        // cron firing time AND the calendar-day classification ("due
        // today / tomorrow / in a week"). Must be one zone so a task
        // due near local midnight is not mis-bucketed. IANA zone name,
        // DST-aware; defaults to Europe/Sofia, where most users are (owner
        // decision 850).
        NOTIFICATIONS_TZ: z
            .string()
            .default('Europe/Sofia')
            .refine(
                (val) => {
                    try {
                        // A bad zone makes the formatter throw RangeError.
                        new Intl.DateTimeFormat('en-US', { timeZone: val });
                        return true;
                    } catch {
                        return false;
                    }
                },
                { message: 'NOTIFICATIONS_TZ must be a valid IANA timezone' },
            ),
    },

    /**
     * NO `client:` BLOCK — client variables live in `src/env-client.ts` (#4764).
     *
     * This module's ~90 server variables are ordinary module code: a browser
     * bundle that reaches this file carries every key name and zod call in it,
     * even though no server VALUE is readable there. One `'use client'`
     * importer put all of it into 124 of 183 routes' First Load JS. Declaring
     * a client variable here would re-create that importer, so they are
     * declared in the small client module instead, and
     * `tests/guards/client-reachable-modules-import-no-server-env.test.ts`
     * walks the import graph to keep this file off the client.
     */

    /**
     * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
     * middlewares) or client-side so we need to destruct manually.
     */
    runtimeEnv: {
        NODE_ENV: process.env.NODE_ENV,
        DATABASE_URL: process.env.DATABASE_URL,
        DIRECT_DATABASE_URL: process.env.DIRECT_DATABASE_URL,
        DATABASE_READ_URL: process.env.DATABASE_READ_URL,
        REDIS_URL: process.env.REDIS_URL,
        NEXTAUTH_URL: process.env.NEXTAUTH_URL,
        AUTH_URL: process.env.AUTH_URL,
        AUTH_SECRET: process.env.AUTH_SECRET,
        JWT_SECRET: process.env.JWT_SECRET,

        GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
        MICROSOFT_CLIENT_ID: process.env.MICROSOFT_CLIENT_ID,
        MICROSOFT_CLIENT_SECRET: process.env.MICROSOFT_CLIENT_SECRET,
        MICROSOFT_TENANT_ID: process.env.MICROSOFT_TENANT_ID,

        RATE_LIMIT_ENABLED: process.env.RATE_LIMIT_ENABLED,
        RATE_LIMIT_MODE: process.env.RATE_LIMIT_MODE,
        AUTH_TEST_MODE: process.env.AUTH_TEST_MODE,
        MFA_REQUIRED_FOR_EVERYONE: process.env.MFA_REQUIRED_FOR_EVERYONE,
        PM_E2E_TODAY: process.env.PM_E2E_TODAY,
        AUTH_REQUIRE_EMAIL_VERIFICATION: process.env.AUTH_REQUIRE_EMAIL_VERIFICATION,
        UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
        UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,

        UPLOAD_DIR: process.env.UPLOAD_DIR,
        FILE_STORAGE_ROOT: process.env.FILE_STORAGE_ROOT,
        FILE_MAX_SIZE_BYTES: process.env.FILE_MAX_SIZE_BYTES,
        FILE_ALLOWED_MIME: process.env.FILE_ALLOWED_MIME,

        STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
        S3_BUCKET: process.env.S3_BUCKET,
        S3_REGION: process.env.S3_REGION,
        S3_ENDPOINT: process.env.S3_ENDPOINT,
        S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,

        CLAMAV_HOST: process.env.CLAMAV_HOST,

        LOOKUP_HASH_KEY: process.env.LOOKUP_HASH_KEY,
        DERIVED_SUBKEY_KEY: process.env.DERIVED_SUBKEY_KEY,

        PIPELOCK_PUBLIC_KEY: process.env.PIPELOCK_PUBLIC_KEY,

        DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY,
        DATA_ENCRYPTION_KEY_PREVIOUS: process.env.DATA_ENCRYPTION_KEY_PREVIOUS,
        WEB_BOT_AUTH_SIGNING_KEY: process.env.WEB_BOT_AUTH_SIGNING_KEY,
        WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY: process.env.WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY,

        CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
        EGRESS_PRIVATE_CIDR_ALLOWLIST: process.env.EGRESS_PRIVATE_CIDR_ALLOWLIST,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS,
        SMTP_FROM: process.env.SMTP_FROM,
        AUDIT_EDITION_HOSTS: process.env.AUDIT_EDITION_HOSTS,
        APP_HOSTS: process.env.APP_HOSTS,
        AUDIT_EDITION_SMTP_FROM: process.env.AUDIT_EDITION_SMTP_FROM,
        SUPPORT_EMAIL: process.env.SUPPORT_EMAIL,
        STATUS_PAGE_URL: process.env.STATUS_PAGE_URL,

        STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
        STRIPE_PRICE_ID_PRO: process.env.STRIPE_PRICE_ID_PRO,
        STRIPE_PRICE_ID_ENTERPRISE: process.env.STRIPE_PRICE_ID_ENTERPRISE,
        STRIPE_PRICE_ID_MODULE_CRM: process.env.STRIPE_PRICE_ID_MODULE_CRM,
        STRIPE_PRICE_ID_MODULE_ERP: process.env.STRIPE_PRICE_ID_MODULE_ERP,
        STRIPE_PRICE_ID_MODULE_BUSINESS: process.env.STRIPE_PRICE_ID_MODULE_BUSINESS,
        STRIPE_PRICE_ID_MODULE_PM: process.env.STRIPE_PRICE_ID_MODULE_PM,
        STRIPE_PORTAL_CONFIGURATION_ID_MODULES: process.env.STRIPE_PORTAL_CONFIGURATION_ID_MODULES,
        APP_URL: process.env.APP_URL,
        BUILD_SHA: process.env.BUILD_SHA,
        DOC_PARSER_BASE_URL: process.env.DOC_PARSER_BASE_URL,
        DOC_PARSER_API_KEY: process.env.DOC_PARSER_API_KEY,

        AI_RISK_PROVIDER: process.env.AI_RISK_PROVIDER,
        AI_QUESTIONNAIRE_PROVIDER: process.env.AI_QUESTIONNAIRE_PROVIDER,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        OPENROUTER_MODEL: process.env.OPENROUTER_MODEL,
        AI_LOCAL_BASE_URL: process.env.AI_LOCAL_BASE_URL,
        AI_LOCAL_MODEL: process.env.AI_LOCAL_MODEL,
        AI_LOCAL_API_KEY: process.env.AI_LOCAL_API_KEY,
        AI_EMBED_LOCAL_BASE_URL: process.env.AI_EMBED_LOCAL_BASE_URL,
        AI_EMBED_LOCAL_MODEL: process.env.AI_EMBED_LOCAL_MODEL,
        AI_EMBED_LOCAL_DIMENSIONS: process.env.AI_EMBED_LOCAL_DIMENSIONS,
        AI_EMBED_LOCAL_QUERY_PREFIX: process.env.AI_EMBED_LOCAL_QUERY_PREFIX,
        AI_EMBED_LOCAL_PASSAGE_PREFIX: process.env.AI_EMBED_LOCAL_PASSAGE_PREFIX,
        AI_RERANK_LOCAL_BASE_URL: process.env.AI_RERANK_LOCAL_BASE_URL,
        AI_RERANK_LOCAL_MODEL: process.env.AI_RERANK_LOCAL_MODEL,
        AI_GUARD_NEMO_BASE_URL: process.env.AI_GUARD_NEMO_BASE_URL,
        AI_PII_BASE_URL: process.env.AI_PII_BASE_URL,
        AI_PII_CONFIG_HASH: process.env.AI_PII_CONFIG_HASH,
        AI_RISK_DAILY_QUOTA: process.env.AI_RISK_DAILY_QUOTA,
        AI_RISK_USER_RPM: process.env.AI_RISK_USER_RPM,
        AI_RISK_ENABLED: process.env.AI_RISK_ENABLED,
        AI_RISK_PLAN_REQUIRED: process.env.AI_RISK_PLAN_REQUIRED,
        AI_RISK_SUGGESTIONS_ENABLED: process.env.AI_RISK_SUGGESTIONS_ENABLED,
        AI_ASSISTANT_ENABLED: process.env.AI_ASSISTANT_ENABLED,
        AI_ASSISTANT_MODULE_ACCESS: process.env.AI_ASSISTANT_MODULE_ACCESS,
        AI_MODULE_QUESTIONS: process.env.AI_MODULE_QUESTIONS,
        A2A_HOST_CONSUMERS: process.env.A2A_HOST_CONSUMERS,
        A2A_HOST_CONSUMER_TOKEN_SECRET: process.env.A2A_HOST_CONSUMER_TOKEN_SECRET,
        A2A_GRPC_PORT: process.env.A2A_GRPC_PORT,
        A2A_GRPC_INTERFACE: process.env.A2A_GRPC_INTERFACE,
        COLLAB_PORT: process.env.COLLAB_PORT,
        COLLAB_INTERNAL_PORT: process.env.COLLAB_INTERNAL_PORT,
        COLLAB_INTERNAL_URL: process.env.COLLAB_INTERNAL_URL,
        AGENT_DRIVER_FLUE: process.env.AGENT_DRIVER_FLUE,
        AGENT_DRIVER_TOOL_RUNNER: process.env.AGENT_DRIVER_TOOL_RUNNER,
        VECTOR_STORE_BACKEND: process.env.VECTOR_STORE_BACKEND,
        AGENT_BEHAVIOUR_DETECTOR: process.env.AGENT_BEHAVIOUR_DETECTOR,
        AGENT_BEHAVIOUR_DETECTOR_TENANTS: process.env.AGENT_BEHAVIOUR_DETECTOR_TENANTS,
        AGENT_BEHAVIOUR_DETECTOR_LATCH: process.env.AGENT_BEHAVIOUR_DETECTOR_LATCH,
        AGENT_DEFAULT_CONCURRENT_RUNS: process.env.AGENT_DEFAULT_CONCURRENT_RUNS,
        AGENT_INTERACTIVE_RUNS: process.env.AGENT_INTERACTIVE_RUNS,
        AGENT_PROFILES: process.env.AGENT_PROFILES,
        AGENT_PROFILES_TENANTS: process.env.AGENT_PROFILES_TENANTS,
        MODULE_PREVIEW_CRM_TENANTS: process.env.MODULE_PREVIEW_CRM_TENANTS,
        MODULE_PREVIEW_ERP_TENANTS: process.env.MODULE_PREVIEW_ERP_TENANTS,
        MODULE_PREVIEW_PM_TENANTS: process.env.MODULE_PREVIEW_PM_TENANTS,
        AGENT_MANAGED_AGENTS: process.env.AGENT_MANAGED_AGENTS,
        AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID: process.env.AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID,
        AGENT_MANAGED_AGENTS_HOSTED_API_KEY: process.env.AGENT_MANAGED_AGENTS_HOSTED_API_KEY,
        AGENT_CODE_EXECUTION: process.env.AGENT_CODE_EXECUTION,
        AUTOMATION_WEB_EVENTS_ENABLED: process.env.AUTOMATION_WEB_EVENTS_ENABLED,
        MODULE_JOB_QUEUE_ENABLED: process.env.MODULE_JOB_QUEUE_ENABLED,
        WORKER_QUEUE: process.env.WORKER_QUEUE,
        EVALS_CARD_HIDDEN_ORG_SLUGS: process.env.EVALS_CARD_HIDDEN_ORG_SLUGS,
        EVALS_SWITCH_ORG_SLUGS: process.env.EVALS_SWITCH_ORG_SLUGS,
        EVALS_SWITCH_READ_TOKEN: process.env.EVALS_SWITCH_READ_TOKEN,
        AGENT_FLUE_MODEL: process.env.AGENT_FLUE_MODEL,
        AGENT_FLUE_WORKER_MODEL: process.env.AGENT_FLUE_WORKER_MODEL,
        AGENT_TOOL_RUNNER_MODEL_BALANCED: process.env.AGENT_TOOL_RUNNER_MODEL_BALANCED,
        AGENT_TOOL_RUNNER_MODEL_DEEP: process.env.AGENT_TOOL_RUNNER_MODEL_DEEP,
        AI_QUESTIONNAIRE_ENABLED: process.env.AI_QUESTIONNAIRE_ENABLED,
        SANDBOX_RUNTIME_CONFIG_DIGEST: process.env.SANDBOX_RUNTIME_CONFIG_DIGEST,
        SANDBOX_RUNTIME_APPLIED_AT: process.env.SANDBOX_RUNTIME_APPLIED_AT,
        SANDBOX_RUNTIME_CHANNELS: process.env.SANDBOX_RUNTIME_CHANNELS,
        SANDBOX_RUNTIME_GATEWAY_ENDPOINT: process.env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT,
        SANDBOX_RUNTIME_CA_CERT_PATH: process.env.SANDBOX_RUNTIME_CA_CERT_PATH,
        SANDBOX_RUNTIME_CLIENT_CERT_PATH: process.env.SANDBOX_RUNTIME_CLIENT_CERT_PATH,
        SANDBOX_RUNTIME_CLIENT_KEY_PATH: process.env.SANDBOX_RUNTIME_CLIENT_KEY_PATH,
        SANDBOX_RUNTIME_GATEWAY_PROJECT: process.env.SANDBOX_RUNTIME_GATEWAY_PROJECT,
        SANDBOX_RUNTIME_GATEWAY_ZONE: process.env.SANDBOX_RUNTIME_GATEWAY_ZONE,
        SANDBOX_RUNTIME_GATEWAY_INSTANCE: process.env.SANDBOX_RUNTIME_GATEWAY_INSTANCE,
        SANDBOX_RUNTIME_HEALTH_URL: process.env.SANDBOX_RUNTIME_HEALTH_URL,
        SANDBOX_EXECUTION_ENABLED: process.env.SANDBOX_EXECUTION_ENABLED,
        AI_POSTURE_PROVIDER: process.env.AI_POSTURE_PROVIDER,
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
        ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
        ANTHROPIC_WORKSPACE_ID: process.env.ANTHROPIC_WORKSPACE_ID,
        ANTHROPIC_CUSTOM_HEADERS: process.env.ANTHROPIC_CUSTOM_HEADERS,
        TYPESAFE_API_KEY: process.env.TYPESAFE_API_KEY,

        AUDIT_STREAM_RETRY_ENABLED: process.env.AUDIT_STREAM_RETRY_ENABLED,
        ENCRYPTION_DECRYPT_FAIL_CLOSED: process.env.ENCRYPTION_DECRYPT_FAIL_CLOSED,
        VENDOR_MONITOR_ENABLED: process.env.VENDOR_MONITOR_ENABLED,
        VENDOR_MONITOR_BREACH_PROVIDER: process.env.VENDOR_MONITOR_BREACH_PROVIDER,
        VENDOR_MONITOR_TLS_PROVIDER: process.env.VENDOR_MONITOR_TLS_PROVIDER,
        NVD_SYNC_ENABLED: process.env.NVD_SYNC_ENABLED,
        PM_INTAKE_PUBLIC_FORMS: process.env.PM_INTAKE_PUBLIC_FORMS,
        PM_PUBLIC_LINKS: process.env.PM_PUBLIC_LINKS,
        PM_PROJECT_GUESTS: process.env.PM_PROJECT_GUESTS,
        PM_INTAKE_EMAIL: process.env.PM_INTAKE_EMAIL,
        PM_EMAIL_COMMENTS: process.env.PM_EMAIL_COMMENTS,
        PM_INTAKE_EMAIL_DOMAIN: process.env.PM_INTAKE_EMAIL_DOMAIN,
        PM_INTAKE_EMAIL_AUTHSERV_ID: process.env.PM_INTAKE_EMAIL_AUTHSERV_ID,
        PM_RESEND_API_KEY: process.env.PM_RESEND_API_KEY,
        PM_RESEND_WEBHOOK_SECRET: process.env.PM_RESEND_WEBHOOK_SECRET,
        PM_CALENDAR_SYNC: process.env.PM_CALENDAR_SYNC,
        PM_SLACK: process.env.PM_SLACK,
        PM_SLACK_APP_ID: process.env.PM_SLACK_APP_ID,
        PM_SLACK_CLIENT_ID: process.env.PM_SLACK_CLIENT_ID,
        PM_SLACK_CLIENT_SECRET: process.env.PM_SLACK_CLIENT_SECRET,
        PM_SLACK_SIGNING_SECRET: process.env.PM_SLACK_SIGNING_SECRET,
        PM_FILES: process.env.PM_FILES,
        PM_FILE_UPLOAD_STAGING_PATH: process.env.PM_FILE_UPLOAD_STAGING_PATH,
        PM_IMPORTS: process.env.PM_IMPORTS,
        PM_IMPORT_JIRA: process.env.PM_IMPORT_JIRA,
        PM_IMPORT_LINEAR: process.env.PM_IMPORT_LINEAR,
        PM_KNOWLEDGE: process.env.PM_KNOWLEDGE,
        PM_STATUS_REPORT_SENDING: process.env.PM_STATUS_REPORT_SENDING,
        PM_WORKSPACE_EXPORT: process.env.PM_WORKSPACE_EXPORT,
        PM_FEEDBACK_FORM_URL: process.env.PM_FEEDBACK_FORM_URL,
        PM_FILE_MAX_BYTES: process.env.PM_FILE_MAX_BYTES,
        PM_FILE_WORKSPACE_MAX_BYTES: process.env.PM_FILE_WORKSPACE_MAX_BYTES,
        NVD_API_KEY: process.env.NVD_API_KEY,
        PLATFORM_ADMIN_API_KEY: process.env.PLATFORM_ADMIN_API_KEY,
        PLATFORM_ADMIN_API_KEY_PREVIOUS: process.env.PLATFORM_ADMIN_API_KEY_PREVIOUS,
        NOTIFICATIONS_TZ: process.env.NOTIFICATIONS_TZ,
    },
    /**
     * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation.
     * This is especially useful for Docker builds.
     */
    skipValidation: !!process.env.SKIP_ENV_VALIDATION,
    /**
     * Makes it so that empty strings are treated as undefined.
     * `SOME_VAR: z.string()` and `SOME_VAR=''` will throw an error.
     */
    emptyStringAsUndefined: true,
});

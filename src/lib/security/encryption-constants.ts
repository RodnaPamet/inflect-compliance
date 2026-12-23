/**
 * GAP-03 — Shared encryption constants.
 *
 * Tiny standalone module so the env-validation schema (`src/env.ts`),
 * the encryption runtime (`src/lib/security/encryption.ts`), and the
 * server-startup hook (`src/instrumentation.ts`) can reference the
 * same dev-fallback key without a circular import. Putting this
 * value in any of those three modules would force the others to
 * pull in their full dependency graph just to compare a string.
 */

/**
 * The hard-coded fallback key used by `getRawKeyMaterial()` in
 * development and test when `DATA_ENCRYPTION_KEY` is unset.
 *
 * NEVER acceptable in production. Three independent guards refuse
 * to start a production process whose live key equals this value:
 *
 *   1. Zod schema (`src/env.ts`) — validation error at module load.
 *   2. Startup hook (`src/instrumentation.ts`) — process.exit(1).
 *   3. Test guard (`tests/unit/security/startup-encryption-check.test.ts`)
 *      — CI fails if either of the above stops checking.
 *
 * The value is documented in source intentionally; its security
 * property is "well-known + refused in production", not "secret".
 */
export const DEV_FALLBACK_DATA_ENCRYPTION_KEY =
    'inflect-dev-encryption-key-not-for-production-use!!';

/**
 * How the environment templates spell "put a key here". Each form holds a `_`
 * or a `-`, which `openssl rand -base64` and `-hex` never print, so a key made
 * the documented way cannot match.
 */
const PLACEHOLDER_KEY = /^["'\s]*(?:change[_-]me|replace[_-]me|your[_-]encryption[_-]key)/i;

/**
 * True for a key left as an environment template wrote it. It is long enough
 * to pass the length check, and it is as public as the dev fallback, so
 * production refuses it the same way. Asked of the primary key only: a
 * deployment that ran on one rotates off it by naming it as
 * `DATA_ENCRYPTION_KEY_PREVIOUS`.
 */
export function isPlaceholderEncryptionKey(key: string): boolean {
    return PLACEHOLDER_KEY.test(key);
}

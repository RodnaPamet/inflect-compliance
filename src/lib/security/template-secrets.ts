/**
 * Secrets published in this repository's environment templates.
 *
 * `.env*.example` files hold placeholder values anybody can read, so a
 * production process running on one has no secret at all. This module is the
 * one list of what those placeholders look like, read by the env schema
 * (`src/env.ts`) and the web startup hook (`src/instrumentation.ts`).
 * `tests/unit/security/template-secrets.test.ts` reads the values out of the
 * template files, so a new placeholder that is not covered here fails there.
 *
 * Pure and free of imports: the env schema is evaluated on the edge too.
 */

/**
 * Every form carries `_` or `-` inside the words, which `openssl rand -base64`
 * and `-hex` never print, and counts only at the start of the value, so a
 * generated secret cannot match.
 */
const TEMPLATE_VALUE =
    /^["'\s]*(?:change[_-]me|replace[_-]me|your[_-]secret[_-]key|test[_-](?:auth|jwt)[_-]secret)/i;

export function isTemplateSecret(value: string): boolean {
    return TEMPLATE_VALUE.test(value);
}

/**
 * Whether published values are refused here. `next start` forces
 * NODE_ENV=production on the CI harnesses too, and they boot on the test
 * templates' values; the two switches are the ones the AUTH_TEST_MODE refusal
 * already exempts.
 */
function refusesTemplateValues(env: NodeJS.ProcessEnv): boolean {
    return (
        env.NODE_ENV === 'production' &&
        env.NEXT_TEST_MODE !== '1' &&
        env.SYNTHETIC_TEST_HARNESS !== '1'
    );
}

/** The refusal for a secret variable, or undefined. Never carries the value. */
export function templateSecretRefusal(
    name: string,
    value: string | undefined,
    env: NodeJS.ProcessEnv,
): string | undefined {
    if (!refusesTemplateValues(env) || !value || !isTemplateSecret(value)) return undefined;
    return (
        `${name} is still the value published in an environment template, which anybody can read. ` +
        'Refusing to boot. Generate a real one with: openssl rand -base64 32'
    );
}

/** The same refusal for the password inside a connection URL. */
export function templatePasswordRefusal(
    name: string,
    value: string | undefined,
    env: NodeJS.ProcessEnv,
): string | undefined {
    if (!refusesTemplateValues(env) || !value) return undefined;
    let password: string;
    try {
        password = decodeURIComponent(new URL(value).password);
    } catch {
        // Not a URL, or a password that is not percent-encoded: neither is a
        // published value, and the field's own checks judge the rest.
        return undefined;
    }
    if (!isTemplateSecret(password)) return undefined;
    return (
        `${name} still carries the password published in an environment template, which anybody can read. ` +
        'Refusing to boot. Set a real one on the server and in this URL; generate it with: openssl rand -hex 32'
    );
}

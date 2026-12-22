/**
 * The production check for the PM module's inbound email (Islestone module
 * A9c; Islestone's `startup-intake-email-check.ts`, sub-phase 2.6c, same
 * licensor).
 *
 * `PM_INTAKE_EMAIL=1` without the provider's API key and webhook secret opens
 * a webhook that can verify nothing and a job that can fetch nothing, so a
 * production process refuses it. `src/env.ts` asks this at module load, and
 * `src/instrumentation.ts` and `scripts/worker.ts` (which fetches the mail)
 * ask it again, so it also holds when `SKIP_ENV_VALIDATION=1` leaks into the
 * runtime container. The reason names variables, never a value.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

export function checkProductionPmIntakeEmail(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production') return { ok: true };
    if (env.PM_INTAKE_EMAIL !== '1') return { ok: true };
    const missing = ['PM_RESEND_API_KEY', 'PM_RESEND_WEBHOOK_SECRET'].filter((key) => !env[key]?.trim());
    if (missing.length > 0) {
        return {
            ok: false,
            reason: `PM_INTAKE_EMAIL=1 but ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set: inbound email can be neither verified nor fetched.`,
        };
    }
    if (!env.PM_RESEND_WEBHOOK_SECRET!.startsWith('whsec_')) {
        return { ok: false, reason: 'PM_RESEND_WEBHOOK_SECRET must be the whsec_ signing secret Resend shows for the webhook.' };
    }
    return { ok: true };
}

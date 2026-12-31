/**
 * The production check for Slack in the PM module (Islestone module A38b;
 * Islestone's `startup-chat-check.ts`, sub-phase 5.4a, same licensor).
 *
 * `PM_SLACK=1` without the Slack app's four values opens a receiver that can
 * verify nothing and a page that can connect nothing, so a production process
 * refuses it. `src/env.ts` asks this at module load, and
 * `src/instrumentation.ts` and `scripts/worker.ts` (which calls Slack) ask it
 * again, so it also holds when `SKIP_ENV_VALIDATION=1` leaks into the runtime
 * container. The reason names variables, never a value.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

const NEEDED = ['PM_SLACK_APP_ID', 'PM_SLACK_CLIENT_ID', 'PM_SLACK_CLIENT_SECRET', 'PM_SLACK_SIGNING_SECRET'] as const;

export function checkProductionPmSlack(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production' || env.PM_SLACK !== '1') return { ok: true };
    const missing = NEEDED.filter((key) => !env[key]?.trim());
    if (missing.length === 0) return { ok: true };
    return { ok: false, reason: `PM_SLACK=1 but ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set: Slack could be neither connected nor believed.` };
}

/**
 * The production check for the PM module's calendar sync (Islestone module
 * A18a; Islestone's `startup-calendar-sync-check.ts`, sub-phase 3.3b, same
 * licensor; its owner decision 236).
 *
 * `PM_CALENDAR_SYNC=1` reuses the sign-in apps (`GOOGLE_*`, `MICROSOFT_*`).
 * With neither pair complete it would open a page that can connect nothing and
 * jobs that can refresh nothing, so a production process refuses it. A value
 * still the template's placeholder is not one, as Platform's
 * `calendarClientConfigured` reads it. `src/env.ts` asks this at module load,
 * and `src/instrumentation.ts` and `scripts/worker.ts` (which runs the sync)
 * ask it again, so it also holds when `SKIP_ENV_VALIDATION=1` leaks into the
 * runtime container. The reason names variables, never a value.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

const PAIRS = [
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
] as const;

const isSet = (value: string | undefined) => Boolean(value?.trim()) && !/^(your-|replace_me)/i.test(value!.trim());

export function checkProductionPmCalendarSync(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production') return { ok: true };
    if (env.PM_CALENDAR_SYNC !== '1') return { ok: true };
    if (PAIRS.some((pair) => pair.every((key) => isSet(env[key])))) return { ok: true };
    return {
        ok: false,
        reason: `PM_CALENDAR_SYNC=1 but neither ${PAIRS.map((pair) => pair.join(' and ')).join(' nor ')} are set: no calendar could be connected.`,
    };
}

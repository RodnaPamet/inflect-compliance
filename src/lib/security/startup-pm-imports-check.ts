/**
 * The production check for the PM module's imports (Islestone module A39a;
 * Islestone's `startup-import-check.ts`, sub-phase 5.5a, same licensor).
 *
 * `PM_IMPORTS=1` opens imports. The web container writes an uploaded CSV file to
 * the staging directory and the worker reads it there, so without a named one
 * each would use its own disk and no dry run could find its file. A production
 * process refuses that. `src/env.ts` asks this at module load, and
 * `src/instrumentation.ts` and `scripts/worker.ts` ask it again, so it also
 * holds when `SKIP_ENV_VALIDATION=1` leaks into the runtime container.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

export function checkProductionPmImports(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production' || env.PM_IMPORTS !== '1' || env.PM_FILE_UPLOAD_STAGING_PATH) return { ok: true };
    return { ok: false, reason: 'PM_IMPORTS=1 but PM_FILE_UPLOAD_STAGING_PATH is not set: the worker could not read an uploaded file.' };
}

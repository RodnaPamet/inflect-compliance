/**
 * The production check for the PM module's imports (Islestone module A39a;
 * Islestone's `startup-import-check.ts`, sub-phase 5.5a, same licensor).
 *
 * `PM_IMPORTS=1` opens imports. The web container writes an uploaded CSV file to
 * the staging directory and the worker reads it there, so without a named one
 * each would use its own disk and no dry run could find its file. A production
 * process refuses that, and `PM_IMPORT_JIRA=1` (A39d) or `PM_IMPORT_LINEAR=1` (A40a)
 * without the module's files (`PM_FILES=1`, whose own check asks for a store
 * and a scanner): the attachments of either go through their path. `src/env.ts` asks this at module load, and
 * `src/instrumentation.ts` and `scripts/worker.ts` ask it again, so it also
 * holds when `SKIP_ENV_VALIDATION=1` leaks into the runtime container.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

export function checkProductionPmImports(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production' || env.PM_IMPORTS !== '1') return { ok: true };
    if (!env.PM_FILE_UPLOAD_STAGING_PATH) return { ok: false, reason: 'PM_IMPORTS=1 but PM_FILE_UPLOAD_STAGING_PATH is not set: the worker could not read an uploaded file.' };
    if (env.PM_IMPORT_JIRA === '1' && env.PM_FILES !== '1') return { ok: false, reason: 'PM_IMPORT_JIRA=1 but PM_FILES is not 1: a Jira project\'s attachments would have no store and no malware check.' };
    if (env.PM_IMPORT_LINEAR === '1' && env.PM_FILES !== '1') return { ok: false, reason: 'PM_IMPORT_LINEAR=1 but PM_FILES is not 1: a Linear team\'s files would have no store and no malware check.' };
    return { ok: true };
}

/**
 * The production check for the PM module's files (Islestone module A31a;
 * Islestone's `startup-file-storage-check.ts`, sub-phase 4.4a, same licensor;
 * its owner decisions 449 and 450).
 *
 * `PM_FILES=1` opens uploads. Without a store nothing could be kept, without
 * the scanner no upload could ever finish its check, and without a named
 * staging directory the web container would write chunks to its own disk, where
 * the worker that checks them cannot read them. A production process refuses
 * each. `src/env.ts` asks this at module load, and `src/instrumentation.ts` and
 * `scripts/worker.ts` (which runs the check) ask it again, so it also holds
 * when `SKIP_ENV_VALIDATION=1` leaks into the runtime container. The reason
 * names variables, never a value.
 */
import type { StartupCheckOutcome } from './startup-encryption-check';

export function checkProductionPmFiles(env: Readonly<Record<string, string | undefined>>): StartupCheckOutcome {
    if (env.NODE_ENV !== 'production' || env.PM_FILES !== '1') return { ok: true };
    const missing = [
        ...(env.PM_FILE_UPLOAD_STAGING_PATH ? [] : ['PM_FILE_UPLOAD_STAGING_PATH']),
        ...(env.CLAMAV_HOST ? [] : ['CLAMAV_HOST']),
        ...(env.STORAGE_PROVIDER === 'local' || env.S3_BUCKET ? [] : ['S3_BUCKET']),
    ];
    if (missing.length === 0) return { ok: true };
    return { ok: false, reason: `PM_FILES=1 but ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set: no file could be received, checked and stored.` };
}

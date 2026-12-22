/**
 * The imports' deployment switch (Islestone module A39a; Islestone's
 * `src/lib/import/switch.ts`, sub-phase 5.5a, same licensor).
 *
 *   PM_IMPORTS=1   open
 *   anything else        closed, everywhere
 *
 * Islestone opens imports outside production when unset; here, as with the
 * module's files and calendar sync, a deployment says so: an import's file waits
 * on the staging directory the app and the worker share
 * (`PM_FILE_UPLOAD_STAGING_PATH`). Closed, every import route is a 404 and no
 * import job writes. Server-only.
 */
import { env } from '@/env';

export function isPmImportsOpen(): boolean {
    return env.PM_IMPORTS === '1';
}

/**
 * The imports' deployment switches (Islestone modules A39a and A39d;
 * Islestone's `src/lib/import/switch.ts`, sub-phases 5.5a and 5.5b, same
 * licensor).
 *
 *   PM_IMPORTS=1       open
 *   PM_IMPORT_JIRA=1   Jira Cloud too, while imports are open
 *   anything else            closed, everywhere
 *
 * Islestone opens imports outside production when unset; here, as with the
 * module's files and calendar sync, a deployment says so: an import's file waits
 * on the staging directory the app and the worker share
 * (`PM_FILE_UPLOAD_STAGING_PATH`). Closed, every import route is a 404 and no
 * import job writes. Jira has its own switch because its shapes are to be checked
 * against a real site before an operator opens it. Server-only.
 */
import { env } from '@/env';

export function isPmImportsOpen(): boolean {
    return env.PM_IMPORTS === '1';
}

export function isPmJiraImportOpen(): boolean {
    return isPmImportsOpen() && env.PM_IMPORT_JIRA === '1';
}

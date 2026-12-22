/**
 * The imports' deployment switches (Islestone modules A39a, A39d and A40a;
 * Islestone's `src/lib/import/switch.ts`, sub-phases 5.5a and 5.5b, same
 * licensor).
 *
 *   PM_IMPORTS=1         open
 *   PM_IMPORT_JIRA=1     Jira Cloud too, while imports are open
 *   PM_IMPORT_LINEAR=1   Linear too, while imports are open
 *   anything else              closed, everywhere
 *
 * Islestone opens imports outside production when unset; here, as with the
 * module's files and calendar sync, a deployment says so: an import's file waits
 * on the staging directory the app and the worker share
 * (`PM_FILE_UPLOAD_STAGING_PATH`). Closed, every import route is a 404 and no
 * import job writes. Jira and Linear have switches of their own because their
 * shapes are to be checked against a real site before an operator opens them.
 * Server-only.
 */
import type { ImportSourceKind } from '@prisma/client';

import { env } from '@/env';

export function isPmImportsOpen(): boolean {
    return env.PM_IMPORTS === '1';
}

export function isPmJiraImportOpen(): boolean {
    return isPmImportsOpen() && env.PM_IMPORT_JIRA === '1';
}

export function isPmLinearImportOpen(): boolean {
    return isPmImportsOpen() && env.PM_IMPORT_LINEAR === '1';
}

/** Whether imports from this kind of source are open: a file's with imports themselves. */
export function isPmImportKindOpen(kind: ImportSourceKind): boolean {
    if (kind === 'CSV') return isPmImportsOpen();
    return kind === 'JIRA' ? isPmJiraImportOpen() : isPmLinearImportOpen();
}

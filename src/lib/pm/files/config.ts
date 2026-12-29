/**
 * The deployment's file settings (Islestone module A31a; Islestone's
 * `src/lib/files/config.ts`, sub-phase 4.4a, same licensor; its owner
 * decisions 450 and 453).
 *
 *   PM_FILES=1   open
 *   anything else        closed, everywhere
 *
 * Closed, every file route of the module is a 404, no file job does anything
 * and the pages do not show it. Islestone had no switch of its own: a
 * configured store opened it. Here the store is Platform's and is configured
 * already, while the module's check also needs a staging volume the app and the
 * worker share, so a deployment says when that is in place.
 *
 * The store (`STORAGE_PROVIDER`, the bucket) and the scanner (`CLAMAV_HOST`)
 * are Platform's settings. Server-only.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { env } from '@/env';

import type { FileCeilings } from './limits';

export const DEFAULT_FILE_MAX_BYTES = 104_857_600;
export const DEFAULT_FILE_WORKSPACE_MAX_BYTES = 10_737_418_240;
/** Checks at once in one worker process: each holds its file in memory once. */
export const FILE_CHECK_CONCURRENCY = 2;
/** A removed attachment is purged this many days later. */
export const ATTACHMENT_PURGE_DAYS = 30;
/** A held file nobody allowed is removed this many days after its check (Islestone's decisions 462 and 463). */
export const HELD_FILE_DAYS = 30;

export function isPmFilesOpen(): boolean {
    return env.PM_FILES === '1';
}

/** The deployment's ceilings (`PM_FILE_MAX_BYTES`, `PM_FILE_WORKSPACE_MAX_BYTES`). */
export function fileCeilings(): FileCeilings {
    return {
        maxFileBytes: BigInt(env.PM_FILE_MAX_BYTES ?? DEFAULT_FILE_MAX_BYTES),
        maxWorkspaceBytes: BigInt(env.PM_FILE_WORKSPACE_MAX_BYTES ?? DEFAULT_FILE_WORKSPACE_MAX_BYTES),
    };
}

/** The staging directory uploads are written into and the check reads from. */
export function uploadStagingRoot(): string {
    // A run-time directory, never a file the server reads at build time: without
    // the ignore Turbopack traces the whole repository into the standalone output.
    return path.resolve(/*turbopackIgnore: true*/ env.PM_FILE_UPLOAD_STAGING_PATH || '.data/pm-uploads');
}

const UPLOAD_ID = /^[a-z0-9]{20,40}$/;

/** The staged bytes of one upload; an id that is not a cuid is refused, so no id walks the tree. */
export function stagedUploadPath(uploadId: string): string {
    if (!UPLOAD_ID.test(uploadId)) throw new Error('Not an upload id');
    return path.join(/*turbopackIgnore: true*/ uploadStagingRoot(), uploadId);
}

/**
 * A new name in the staging directory for bytes that no row names yet: a PDF the module made (`pdf`), or a file an
 * import is taking in (`import`). Whoever writes it renames it into its place or removes it; what a stopped process
 * left is the file sweep's, which knows it by {@link isTemporaryStagedName} (#6906).
 */
export function temporaryStagedPath(kind: 'pdf' | 'import'): string {
    return path.join(/*turbopackIgnore: true*/ uploadStagingRoot(), kind === 'pdf' ? `pdf-${randomUUID()}` : `import-${randomUUID()}.part`);
}

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const TEMPORARY_NAME = new RegExp(`^(?:pdf-${UUID}|import-${UUID}\\.part)$`);

/** Whether a name in the staging directory is one {@link temporaryStagedPath} gives: never an upload's, nor a folder's. */
export function isTemporaryStagedName(name: string): boolean {
    return TEMPORARY_NAME.test(name);
}

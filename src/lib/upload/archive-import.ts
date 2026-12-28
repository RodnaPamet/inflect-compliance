/**
 * The words of a ZIP import, shared by the server and the pages: where one
 * stands, why one ended early and why an entry was left out. Imports nothing,
 * because browser code reads it too.
 */

/** What an archive is unpacked into. The CHECK `ArchiveImport_kind_shape` holds the same list. */
export const ARCHIVE_IMPORT_KINDS = ['EVIDENCE', 'NIS2_EXTERNAL'] as const;
export type ArchiveImportKind = (typeof ARCHIVE_IMPORT_KINDS)[number];

export type ArchiveImportStatus = 'WAITING' | 'RUNNING' | 'DONE' | 'FAILED';

/** Why an import ended before its last entry. What it had taken in by then is kept. */
export const ARCHIVE_IMPORT_FAILURES = [
    'NOT_PERMITTED',
    'STARTER_LEFT',
    'TARGET_GONE',
    'ARCHIVE_UNREADABLE',
    'ARCHIVE_EMPTY',
    'TOO_MANY_FILES',
    'TOO_LARGE_UNPACKED',
    'ARCHIVE_UNSAFE',
    'NO_SPACE',
    'IMPORT_FAILED',
] as const;
export type ArchiveImportFailure = (typeof ARCHIVE_IMPORT_FAILURES)[number];

/** Why one entry was left out by what the archive says of it, before it was unpacked. */
export const ENTRY_SKIPS = [
    'unsafe-path',
    'not-a-file',
    'encrypted',
    'unknown-compression',
    'zip-bomb-ratio',
    'nested-archive',
    'extension-not-allowed',
    'empty',
    'duplicate-name',
] as const;
/** Why one entry could not be taken in once it was opened. */
export const ENTRY_ERRORS = ['damaged', 'infected', 'not-saved', 'no-room-in-target'] as const;
export type EntryLeftOut = (typeof ENTRY_SKIPS)[number] | (typeof ENTRY_ERRORS)[number];

/** How an evidence import stands, as its page reads it. */
export interface EvidenceImportListed {
    /** The import's id. */
    jobId: string;
    fileName: string;
    state: 'waiting' | 'active' | 'completed' | 'failed';
    /** Null until the archive's list of files was read. */
    progress: { extracted: number; skipped: number; errored: number; totalEntries: number } | null;
    /** It goes on by itself once the server has room for the next file, and ends if it has none for a day. */
    waitsForRoom: boolean;
    /** Once it has ended, whichever way. */
    result: { details: { extracted: number; skipped: number; errored: number } } | null;
    failure: { code: ArchiveImportFailure; message: string } | null;
    /** The failure's sentence, or null. */
    failedReason: string | null;
    createdAt: Date | string;
    endedAt: Date | string | null;
}

/** One import asked for by itself: with the files it left out, up to 500 of them. */
export interface EvidenceImportView extends EvidenceImportListed {
    result: { details: { extracted: number; skipped: number; errored: number; skipReasons: Array<{ path: string; reason: EntryLeftOut }> } } | null;
}

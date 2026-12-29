/**
 * Why a ZIP import ended early, in words for the person who started it. The
 * sentences are in the error dictionary, so a Bulgarian page gets them in
 * Bulgarian.
 *
 * @module app-layer/services/archive-import-failure
 */
import { translateErrorMessage } from '@/lib/error-i18n/translate';
import { AppError, ConflictError } from '@/lib/errors/types';
import { getRequestContext } from '@/lib/observability/context';
import type { ArchiveImportFailure } from '@/lib/upload/archive-import';

const MESSAGES: Readonly<Record<ArchiveImportFailure, string>> = {
    NOT_PERMITTED: 'You no longer have permission to add these files, so the import stopped. Files imported before that were kept.',
    STARTER_LEFT: 'The person or API key that started this import no longer has access to the workspace, so it stopped. Files imported before that were kept.',
    TARGET_GONE: 'The record these files were imported for no longer takes files, so the import stopped. Files imported before that were kept.',
    ARCHIVE_UNREADABLE: 'This file could not be opened as a ZIP archive. It may be damaged or only one part of a split archive.',
    ARCHIVE_EMPTY: 'There are no files in this archive.',
    TOO_MANY_FILES: 'This archive holds too many files, so nothing was imported. Split it into smaller archives.',
    TOO_LARGE_UNPACKED: 'The files in this archive take more than 1 TB when unpacked, so nothing was imported. Split it into smaller archives.',
    ARCHIVE_UNSAFE: 'This archive gives false information about its own files, as harmful archives do, so the import stopped. Files imported before that were kept.',
    NO_SPACE: 'There is not enough free space on the server to unpack this archive, so the import stopped. Files imported before that were kept. Ask your administrator.',
    IMPORT_FAILED: 'The archive could not be imported to the end. Files imported before that were kept. Import the rest again.',
};

/** A refusal that ends an import for good: trying again would answer the same. */
export function importRefusal(failure: ArchiveImportFailure): ConflictError {
    return new ConflictError(MESSAGES[failure], { reason: failure });
}

export function archiveImportFailureMessage(code: ArchiveImportFailure): string {
    const locale = getRequestContext()?.locale;
    return locale ? translateErrorMessage(locale, MESSAGES[code]) : MESSAGES[code];
}

/** The failure a permanent refusal is recorded as; `null` for a fault worth another try. */
export function importFailureOf(err: unknown): ArchiveImportFailure | null {
    if (!(err instanceof AppError) || err.status >= 500 || err.status === 429) return null;
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    if (typeof reason === 'string' && Object.hasOwn(MESSAGES, reason)) return reason as ArchiveImportFailure;
    return err.status === 403 ? 'NOT_PERMITTED' : 'TARGET_GONE';
}

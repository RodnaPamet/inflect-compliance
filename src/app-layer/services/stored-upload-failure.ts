/**
 * Why an upload in pieces became no record, in words for the person who sent
 * it. The sentences are in the error dictionary, so a Bulgarian page gets them
 * in Bulgarian.
 *
 * @module app-layer/services/stored-upload-failure
 */
import { translateErrorMessage } from '@/lib/error-i18n/translate';
import { AppError, ConflictError } from '@/lib/errors/types';
import { getRequestContext } from '@/lib/observability/context';
import type { StoredUploadFailure } from '@/lib/upload/stored-upload';

const MESSAGES: Readonly<Record<StoredUploadFailure, string>> = {
    NOT_PERMITTED: 'You no longer have permission to add this file, so it was not saved.',
    UPLOADER_LEFT: 'The person who sent this file is no longer a member of the workspace, so it was not saved.',
    TARGET_GONE: 'The record this file was sent for no longer takes files, so it was not saved.',
    ASSESSMENT_FULL: 'This assessment already holds as many files as it can take.',
    FILE_TYPE_NOT_ALLOWED: 'Files of this type are not accepted, so it was not saved.',
    FILE_INFECTED: 'This file was found to contain malware before, so it is not accepted.',
    SIZE_MISMATCH: 'The file that arrived is not the size it was announced with, so it was not saved. Send it again.',
    PARTS_LOST: 'The file storage no longer has the parts of this file. Send it again.',
    STORE_UNAVAILABLE: 'The file storage did not answer, so the upload did not start. Try again.',
    FINISHING_FAILED: 'The file arrived but could not be saved. Send it again.',
};

/** A refusal that ends an upload for good: trying again would answer the same. */
export function uploadRefusal(failure: StoredUploadFailure): ConflictError {
    return new ConflictError(MESSAGES[failure], { reason: failure });
}

export function storedUploadFailureMessage(code: StoredUploadFailure): string {
    const locale = getRequestContext()?.locale;
    return locale ? translateErrorMessage(locale, MESSAGES[code]) : MESSAGES[code];
}

/** The failure a permanent refusal is recorded as; `null` for a fault worth another try. */
export function uploadFailureOf(err: unknown): StoredUploadFailure | null {
    if (!(err instanceof AppError) || err.status >= 500 || err.status === 429) return null;
    if (err.message === 'FILE_INFECTED') return 'FILE_INFECTED';
    if (err.message === 'FILE_TYPE_NOT_ALLOWED') return 'FILE_TYPE_NOT_ALLOWED';
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    if (typeof reason === 'string' && Object.hasOwn(MESSAGES, reason)) return reason as StoredUploadFailure;
    return err.status === 403 ? 'NOT_PERMITTED' : 'TARGET_GONE';
}

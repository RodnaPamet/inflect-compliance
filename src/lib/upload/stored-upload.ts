/**
 * The words of an upload in pieces, shared by the server and the pages: what a
 * file may be for, where an upload stands and why one failed. Imports nothing,
 * because browser code reads it too.
 */

/** What a file sent in pieces is for. The CHECK `StoredUpload_purpose_known` holds the same list. */
export const STORED_UPLOAD_PURPOSES = [
    'EVIDENCE_FILE',
    'EVIDENCE_ARCHIVE',
    'EVIDENCE_REPLACEMENT',
    'CONTROL_EVIDENCE',
    'NIS2_EXTERNAL_FILE',
    'NIS2_EXTERNAL_ARCHIVE',
    'CLIENT_REQUEST_FILE',
    'REQUEST_TEMPLATE_FILE',
    'INVENTORY_COUNT_EVIDENCE',
] as const;
export type StoredUploadPurpose = (typeof STORED_UPLOAD_PURPOSES)[number];

/**
 *   OPEN       pieces are arriving
 *   RECEIVED   every piece is here; the finishing job hashes and records it
 *   DONE       the record exists
 *   FAILED     it could not become one (`StoredUploadFailure`)
 *   CANCELLED  the person stopped it
 *   EXPIRED    nothing was sent for 48 hours
 */
export type StoredUploadStatus = 'OPEN' | 'RECEIVED' | 'DONE' | 'FAILED' | 'CANCELLED' | 'EXPIRED';

export type StoredUploadResultKind = 'CREATED' | 'REPLACED' | 'DUPLICATE';

export const STORED_UPLOAD_FAILURES = [
    'NOT_PERMITTED',
    'UPLOADER_LEFT',
    'TARGET_GONE',
    'ASSESSMENT_FULL',
    'REQUEST_FULL',
    'REQUEST_CLOSED',
    'FILE_TYPE_NOT_ALLOWED',
    'FILE_INFECTED',
    'SIZE_MISMATCH',
    'PARTS_LOST',
    'STORE_UNAVAILABLE',
    'FINISHING_FAILED',
] as const;
export type StoredUploadFailure = (typeof STORED_UPLOAD_FAILURES)[number];

/** Addresses one request may ask for. */
export const PARTS_PER_REQUEST = 8;
/** How long a part's address works. */
export const PART_URL_TTL_SECONDS = 15 * 60;
/** An upload ends when nothing was sent for this long. */
export const UPLOAD_IDLE_MS = 48 * 60 * 60_000;
export const MAX_OPEN_UPLOADS_PER_PERSON = 3;
export const MAX_OPEN_UPLOADS_PER_WORKSPACE = 20;

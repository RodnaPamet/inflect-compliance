/**
 * Whether a client upload may be opened, for the people looking at it
 * (Infleqt Audit 3H). Uploads are not checked for viruses (owner decision,
 * 2026-12-26); a file an earlier check found infected stays blocked, and both
 * sides of the exchange see that instead of a file that refuses to open. The
 * answer is the download gate's own (`isDownloadAllowed`).
 *
 * Also the limits an upload is held to, so the page can state them before a
 * file is chosen: the lower of the deployment's ceiling and what one upload
 * request can carry, which is what the server refuses on.
 */
import { FILE_ALLOWED_MIME, FILE_MAX_SIZE_BYTES } from '@/lib/storage';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import { MAX_UPLOAD_FILE_BYTES } from '@/lib/upload-size';

export type FileSafety = 'AVAILABLE' | 'FLAGGED';

export function fileSafetyOf(scanStatus: string | null | undefined): FileSafety {
    return !scanStatus || isDownloadAllowed(scanStatus) ? 'AVAILABLE' : 'FLAGGED';
}

export interface UploadLimits {
    /** The largest file accepted, in bytes. */
    maxBytes: number;
    /** The MIME types accepted. */
    acceptedTypes: string[];
}

export function uploadLimits(): UploadLimits {
    return { maxBytes: Math.min(FILE_MAX_SIZE_BYTES, MAX_UPLOAD_FILE_BYTES), acceptedTypes: [...FILE_ALLOWED_MIME] };
}

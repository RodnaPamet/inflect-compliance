/**
 * What a client upload's safety check means to the people looking at it
 * (Infleqt Audit 3H; owner decisions 77 and 79).
 *
 * A file the virus scanner could not check is kept, and in strict mode it
 * cannot be opened until a check clears it. Both sides of the exchange see
 * that instead of a file that simply refuses to open. The answer follows the
 * download gate (`isDownloadAllowed`), so a deployment that serves unchecked
 * files (permissive or disabled scanning) never labels one as waiting.
 *
 * Also the limits an upload is held to, so the page can state them before a
 * file is chosen: the same constants `scanAndWrite` refuses on.
 */
import { FILE_ALLOWED_MIME, FILE_MAX_SIZE_BYTES } from '@/lib/storage';
import { isDownloadAllowed } from '@/lib/storage/av-scan';

export type FileSafety = 'AVAILABLE' | 'WAITING_FOR_CHECK' | 'FLAGGED';

export function fileSafetyOf(scanStatus: string | null | undefined): FileSafety {
    if (scanStatus === 'INFECTED') return 'FLAGGED';
    return isDownloadAllowed(scanStatus) ? 'AVAILABLE' : 'WAITING_FOR_CHECK';
}

export interface UploadLimits {
    /** The largest file accepted, in bytes. */
    maxBytes: number;
    /** The MIME types accepted. */
    acceptedTypes: string[];
}

export function uploadLimits(): UploadLimits {
    return { maxBytes: FILE_MAX_SIZE_BYTES, acceptedTypes: [...FILE_ALLOWED_MIME] };
}

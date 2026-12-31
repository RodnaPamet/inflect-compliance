/**
 * Whether a client upload may be opened, for the people looking at it
 * (Infleqt Audit 3H). Uploads are not checked for viruses (owner decision,
 * 2026-12-26); a file an earlier check found infected stays blocked, and both
 * sides of the exchange see that instead of a file that refuses to open. The
 * answer is the download gate's own (`isDownloadAllowed`).
 *
 * Also the types an upload is held to, so the page can state them before a file
 * is chosen. There is no size: a file may be of any (owner decision, 2026-12-26).
 */
import { FILE_ALLOWED_MIME } from '@/lib/storage';
import { isDownloadAllowed } from '@/lib/storage/av-scan';

export type FileSafety = 'AVAILABLE' | 'FLAGGED';

export function fileSafetyOf(scanStatus: string | null | undefined): FileSafety {
    return !scanStatus || isDownloadAllowed(scanStatus) ? 'AVAILABLE' : 'FLAGGED';
}

export interface UploadLimits {
    /** The MIME types accepted. */
    acceptedTypes: string[];
}

export function uploadLimits(): UploadLimits {
    return { acceptedTypes: [...FILE_ALLOWED_MIME] };
}

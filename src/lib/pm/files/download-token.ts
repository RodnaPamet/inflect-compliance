/**
 * The local store's download link (Islestone module A31b; Islestone's
 * `src/lib/files/download-token.ts`, sub-phase 4.4b, same licensor; its owner
 * decision 460). The local store signs no link, so a download redirects to the
 * app's own token route. The token is bound to the workspace, the attachment
 * and the person, and lives as long as a signed link does; the route reads the
 * session again, so a link passed on is useless to anyone else.
 *
 *   token = <issued, seconds, base 36> "." base64url(HMAC-SHA256(
 *           deriveSubkey('inflect-pm-file-download-v1'),
 *           tenantId | attachmentId | userId | issued))
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { deriveSubkey } from '@/lib/security/encryption';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

const PURPOSE = 'inflect-pm-file-download-v1';
const TOKEN = /^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{43})$/;

export interface DownloadTokenSubject {
    tenantId: string;
    attachmentId: string;
    userId: string;
}

const mac = (s: DownloadTokenSubject, issued: string): Buffer => createHmac('sha256', deriveSubkey(PURPOSE)).update(`${s.tenantId}|${s.attachmentId}|${s.userId}|${issued}`).digest();

export function createDownloadToken(subject: DownloadTokenSubject, now: Date = new Date()): string {
    const issued = Math.floor(now.getTime() / 1000).toString(36);
    return `${issued}.${mac(subject, issued).toString('base64url')}`;
}

/** Whether the token is this subject's and still lives. */
export function downloadTokenHolds(token: string, subject: DownloadTokenSubject, now: Date = new Date()): boolean {
    const [, issued, given] = TOKEN.exec(token) ?? [];
    if (!issued || !given) return false;
    const age = Math.floor(now.getTime() / 1000) - Number.parseInt(issued, 36);
    return age >= 0 && age <= SIGNED_DOWNLOAD_URL_TTL_SECONDS && timingSafeEqual(Buffer.from(given, 'base64url'), mac(subject, issued));
}

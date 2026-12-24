/**
 * One received email's content (Islestone module A9c; Islestone's
 * `src/lib/intake/email/read-content.ts`, sub-phase 2.6c, same licensor): the
 * raw `.eml` when it can be read (headers included, so the sender check and
 * the auto-reply test can run), else Resend's parsed fields, which carry no
 * headers and so are never authenticated. Server-only.
 */
import { env } from '@/env';
import { logger } from '@/lib/observability/logger';
import { contentFromFields, contentFromRaw, type InboundContent } from './content';
import { retrieveReceivedEmail } from './resend-api';
import { downloadRawEmail } from './resend-download';

export async function readInboundContent(emailId: string, log: { component: string } & Record<string, string>): Promise<InboundContent | null> {
    const received = await retrieveReceivedEmail(emailId);
    const fallback = () =>
        received.text || received.html || received.subject
            ? contentFromFields({
                  emailId,
                  subject: received.subject,
                  from: received.from,
                  text: received.text,
                  html: received.html,
                  messageId: received.messageId,
                  attachments: received.attachments,
              })
            : null;
    if (!received.downloadUrl) return fallback();
    const raw = await downloadRawEmail(received.downloadUrl);
    if (!raw.ok) {
        logger.warn('inbound email: raw message not read, using the parsed fields', { ...log, reason: raw.reason });
        return fallback();
    }
    return contentFromRaw(raw.bytes, { emailId, authservId: env.PM_INTAKE_EMAIL_AUTHSERV_ID });
}

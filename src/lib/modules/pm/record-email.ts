/**
 * What a completed checklist record's email says of its PDF (Islestone module A33e;
 * Islestone's `email/checklist-record-completed.tsx`, sub-phase 4.5c, same licensor).
 *
 * The email is queued saying that the PDF is not there, which is true of the email
 * as it is stored; when it leaves, that one sentence becomes the true one
 * (`checklist-record-email.ts`). The sentence is found in whichever language the email
 * was written in, and as its last occurrence, after every name the email carries.
 */
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { SUPPORTED_LOCALES } from '@/lib/locale-constants';

import { escapeHtml } from './email-html';

export type RecordPdfNote = 'attached' | 'tooLarge' | 'unavailable';

/** `body` with the last `from` made `to`; null when it holds none. */
function replaceLast(body: string, from: string, to: string): string | null {
    const at = body.lastIndexOf(from);
    return at === -1 ? null : body.slice(0, at) + to + body.slice(at + from.length);
}

export async function withRecordPdfNote(email: { bodyText: string; bodyHtml: string | null }, note: RecordPdfNote): Promise<{ bodyText: string; bodyHtml: string | null }> {
    for (const locale of SUPPORTED_LOCALES) {
        const t = await workspaceTranslator(locale, 'modules.pm.emails.notice.recordCompleted.pdf');
        const [stored, said] = [t('unavailable'), t(note)];
        const bodyText = replaceLast(email.bodyText, stored, said);
        if (bodyText === null) continue;
        return { bodyText, bodyHtml: email.bodyHtml === null ? null : (replaceLast(email.bodyHtml, escapeHtml(stored), escapeHtml(said)) ?? email.bodyHtml) };
    }
    return { bodyText: email.bodyText, bodyHtml: email.bodyHtml };
}

/**
 * The PM module's email templates (Islestone module A9; Islestone's
 * `buildIntakeRequesterEmail`, same licensor, in the workspace's language),
 * reached only through Platform's `buildModuleEmail` seam
 * (`src/lib/modules/email-templates.ts`).
 *
 * The requester emails of intake from outside. A public form's: "confirm
 * your address", and once it is confirmed, the request's acceptance, decline
 * and merge. An emailed request's (A9c), only to a verified sender: that it
 * was received, with the address to write to for adding to it, then the same
 * three decisions, worded for a request that has no form. They name the form
 * and the request's short reference and never repeat the request's text or
 * link into the app: the requester is not a member. A type without a template here throws, so a writer added before its
 * template fails loudly rather than sending nothing.
 */
import type { EmailNotificationType } from '@prisma/client';

import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import type { ModuleEmailContent } from '@/lib/modules/email-templates';

type Fields = Readonly<Record<string, string | null>>;

const KINDS = {
    PM_INTAKE_CONFIRM_ADDRESS: 'confirm',
    PM_INTAKE_ACCEPTED: 'accepted',
    PM_INTAKE_DECLINED: 'declined',
    PM_INTAKE_MERGED: 'merged',
    PM_INTAKE_RECEIVED_ACK: 'received',
} as const satisfies Partial<Record<EmailNotificationType, string>>;

type Kind = (typeof KINDS)[keyof typeof KINDS];

/** One line, for a subject: no CR, LF or other control character can reach a header. */
export function oneLine(s: string): string {
    return s
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
}

function escapeHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const field = (fields: Fields, key: string): string => {
    const v = fields[key];
    if (typeof v !== 'string' || v.length === 0) throw new Error(`PM email needs ${key}`);
    return v;
};

export async function buildPmEmail(type: EmailNotificationType, fields: Fields, locale: Locale): Promise<ModuleEmailContent> {
    const kind = (KINDS as Partial<Record<EmailNotificationType, Kind>>)[type];
    if (!kind) throw new Error(`The PM module has no template for ${type}`);
    const t = await workspaceTranslator(locale, 'modules.pm.emails.intake');
    const reference = field(fields, 'reference');
    const form = oneLine(fields.formName ?? '');
    const formName = form || t('aForm');
    const confirmUrl = kind === 'confirm' ? field(fields, 'confirmUrl') : null;
    // A decision on a request with no form is about one that came by email.
    const decided = (k: 'accepted' | 'declined' | 'merged') => (form ? t(`${k}.line`, { form, reference }) : t(`${k}.lineByEmail`, { reference }));
    const lines: string[] =
        kind === 'confirm'
            ? [t('confirm.line', { form: formName, reference }), t('confirm.ignore')]
            : kind === 'received'
              ? [t('received.line', { reference }), t('received.add', { address: field(fields, 'replyAddress') }), t('received.later')]
              : kind === 'declined'
                ? [
                      decided('declined'),
                      t('declined.reason', { reason: oneLine(fields.reasonLabel ?? '') || t('declined.noReason') }),
                      ...(fields.explanation ? [fields.explanation] : []),
                  ]
                : [decided(kind)];
    const heading = t(`${kind}.heading`);
    const subject = oneLine(kind === 'confirm' ? t('confirm.subject', { form: formName }) : t(`${kind}.subject`, { reference }));
    const paragraph = (text: string) => `<p style="color: #444; line-height: 1.5; white-space: pre-wrap;">${escapeHtml(text)}</p>`;
    return {
        subject,
        bodyText: [t('greeting'), '', ...lines.flatMap((l) => [l, '']), ...(confirmUrl ? [t('confirm.button') + ': ' + confirmUrl, ''] : []), `— ${heading}`].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(heading)}</h2>
  ${paragraph(t('greeting'))}
  ${lines.map(paragraph).join('\n  ')}
  ${confirmUrl ? `<a href="${escapeHtml(confirmUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('confirm.button'))}</a>` : ''}
</div>`.trim(),
    };
}

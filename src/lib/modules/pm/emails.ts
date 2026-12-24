/**
 * The PM module's email templates (Islestone module A9; Islestone's
 * `buildIntakeRequesterEmail`, same licensor, in the workspace's language),
 * reached only through Platform's `buildModuleEmail` seam
 * (`src/lib/modules/email-templates.ts`).
 *
 * The requester emails of a public intake form: "confirm your address", and
 * once it is confirmed, the request's acceptance, decline and merge. They
 * name the form and the request's short reference and never repeat the
 * request's text or link into the app: the requester is not a member. A
 * type without a template here throws, so a writer added before its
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
    const formName = oneLine(fields.formName ?? '') || t('aForm');
    const confirmUrl = kind === 'confirm' ? field(fields, 'confirmUrl') : null;
    const lines: string[] =
        kind === 'confirm'
            ? [t('confirm.line', { form: formName, reference }), t('confirm.ignore')]
            : kind === 'declined'
              ? [
                    t('declined.line', { form: formName, reference }),
                    t('declined.reason', { reason: oneLine(fields.reasonLabel ?? '') || t('declined.noReason') }),
                    ...(fields.explanation ? [fields.explanation] : []),
                ]
              : [t(`${kind}.line`, { form: formName, reference })];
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

/**
 * The PM module's email templates (Islestone module A9; Islestone's
 * `buildIntakeRequesterEmail`, same licensor, in the workspace's language),
 * reached only through Platform's `buildModuleEmail` seam
 * (`src/lib/modules/email-templates.ts`). The emails to members (A12e) are
 * `./notice-emails.ts`.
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
import type { ModuleEmailContent, ModuleEmailFields } from '@/lib/modules/email-templates';

import { button, field, htmlEmail, oneLine, paragraph, text } from './email-html';
import { buildNoticeEmail } from './notice-emails';

export { oneLine } from './email-html';
/** The module's last word on an email as it leaves (A33e). */
export { finishPmEmail } from './outgoing-email';

/** The types whose body may carry a comment's words (A38a; Islestone's decision 756): Platform's outbox keeps none of it once the email has left. */
export const PM_BODY_CLEARED_ONCE_SENT = ['PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_COMMENTED'] as const satisfies readonly EmailNotificationType[];

const KINDS = {
    PM_INTAKE_CONFIRM_ADDRESS: 'confirm',
    PM_INTAKE_ACCEPTED: 'accepted',
    PM_INTAKE_DECLINED: 'declined',
    PM_INTAKE_MERGED: 'merged',
    PM_INTAKE_RECEIVED_ACK: 'received',
} as const satisfies Partial<Record<EmailNotificationType, string>>;

type Kind = (typeof KINDS)[keyof typeof KINDS];

export async function buildPmEmail(type: EmailNotificationType, fields: ModuleEmailFields, locale: Locale): Promise<ModuleEmailContent> {
    const notice = await buildNoticeEmail(type, fields, locale);
    if (notice) return notice;
    const kind = (KINDS as Partial<Record<EmailNotificationType, Kind>>)[type];
    if (!kind) throw new Error(`The PM module has no template for ${type}`);
    const t = await workspaceTranslator(locale, 'modules.pm.emails.intake');
    const reference = field(fields, 'reference');
    const form = oneLine(text(fields, 'formName') ?? '');
    const formName = form || t('aForm');
    const explanation = text(fields, 'explanation');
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
                      t('declined.reason', { reason: oneLine(text(fields, 'reasonLabel') ?? '') || t('declined.noReason') }),
                      ...(explanation ? [explanation] : []),
                  ]
                : [decided(kind)];
    const heading = t(`${kind}.heading`);
    const subject = oneLine(kind === 'confirm' ? t('confirm.subject', { form: formName }) : t(`${kind}.subject`, { reference }));
    return {
        subject,
        bodyText: [t('greeting'), '', ...lines.flatMap((l) => [l, '']), ...(confirmUrl ? [t('confirm.button') + ': ' + confirmUrl, ''] : []), `— ${heading}`].join('\n'),
        bodyHtml: htmlEmail(heading, [paragraph(t('greeting')), ...lines.map((l) => paragraph(l)), ...(confirmUrl ? [button(confirmUrl, t('confirm.button'))] : [])]),
    };
}

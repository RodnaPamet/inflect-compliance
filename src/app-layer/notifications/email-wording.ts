/**
 * The language an email is written in (#5996, owner decision 2026-11-28).
 *
 * Every email is written in the WORKSPACE's default language, as the
 * task-assigned email has been since 2026-11-25: there is no per-person
 * locale, and an outbox row is sent exactly as it was rendered, so the
 * language is chosen once, when the email is built, from
 * `Tenant.defaultLocale`.
 *
 * Catalogue text an email quotes (a control's name, a questionnaire template,
 * a policy installed from a template) is shown in that language too, through
 * the content dictionary; anything a person wrote or edited goes out as
 * written. The English catalogue reproduces each email as it was before.
 *
 * Server-only: the content dictionary reads its files from disk.
 */
import { localizeContentText } from '@/lib/content-i18n/dictionary';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale-constants';
import { readWorkspaceLocale, workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';

/** Where every email's wording lives, except the task-assigned pair's. */
export const EMAIL_NAMESPACE = 'workspaceText.emails';

export interface EmailWording {
    /** A translator over `EMAIL_NAMESPACE`, in `locale`. */
    t: WorkspaceTranslator;
    locale: Locale;
}

/** The wording for `locale`; an unsupported value reads as the default. */
export async function emailWording(locale: Locale): Promise<EmailWording> {
    return { t: await workspaceTranslator(locale, EMAIL_NAMESPACE), locale };
}

/**
 * The wording for a workspace's emails. A language that cannot be read is no
 * reason to send nothing: the email goes out in English and the failure is
 * logged.
 */
export async function workspaceEmailWording(db: PrismaTx, tenantId: string): Promise<EmailWording> {
    let locale: Locale = DEFAULT_LOCALE;
    try {
        locale = await readWorkspaceLocale(db, tenantId);
    } catch (err) {
        logger.warn('email.workspace_locale_unreadable', {
            component: 'notifications',
            error: err instanceof Error ? err.message : String(err),
        });
    }
    return emailWording(locale);
}

/** Catalogue text in the email's language; a person's own text as written. */
export function catalogueText(w: EmailWording, text: string): string;
export function catalogueText(w: EmailWording, text: string | null | undefined): string | null | undefined;
export function catalogueText(w: EmailWording, text: string | null | undefined): string | null | undefined {
    return localizeContentText(w.locale, text);
}

/**
 * An instant for an email body. English keeps the `toUTCString()` form the
 * emails always used; any other language gets its own long date and time,
 * still in UTC, because a mail client has no idea of the reader's zone.
 */
export function emailDate(locale: Locale, iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    if (locale === DEFAULT_LOCALE) return date.toUTCString();
    const formatted = new Intl.DateTimeFormat(locale, {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: 'UTC',
    }).format(date);
    return `${formatted} UTC`;
}

/**
 * A catalogue message as HTML. The message's own text is escaped with the
 * caller's escaper; each value is a ready-made HTML fragment the caller built
 * (and escaped). The values go through the translator as opaque tokens, so
 * escaping the text never touches a fragment, and a fragment never passes
 * through the escape twice. `plain` carries the values that are not
 * fragments: a count a plural form selects on must reach the translator as a
 * number, never as a token.
 */
export function htmlMessage(
    t: WorkspaceTranslator,
    key: string,
    html: Record<string, string>,
    escape: (text: string) => string,
    plain: Record<string, string | number> = {},
): string {
    const names = Object.keys(html);
    const token = (i: number) => `\u0000${i}\u0000`;
    let out = escape(t(key, { ...plain, ...Object.fromEntries(names.map((name, i) => [name, token(i)])) }));
    names.forEach((name, i) => {
        out = out.split(token(i)).join(html[name]);
    });
    return out;
}

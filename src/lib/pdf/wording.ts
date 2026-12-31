/**
 * The language a report PDF is written in (#5996, owner decision 2026-11-28).
 *
 * An export follows the EXPORTER's language: a download is read by the person
 * who asked for it, as a page is. A report generated where nobody asked (a
 * scheduled risk report, a campaign's closeout evidence) is in the workspace's
 * default language, as an email is.
 *
 * Catalogue text a report quotes (a control's name, a requirement's title) is
 * shown in that language through the content dictionary; anything a person
 * wrote or edited is printed as written.
 *
 * Server-only: the content dictionary reads its files from disk.
 */
import { localizeContentText } from '@/lib/content-i18n/dictionary';
import { DEFAULT_LOCALE, LOCALE_COOKIE, resolveLocale, type Locale } from '@/lib/locale-constants';
import { readWorkspaceLocale, workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { wallClockIn } from '@/lib/tasks/deadline';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';

/** Where every report's wording lives. */
export const REPORT_NAMESPACE = 'workspaceText.reports';

export interface ReportWording {
    /** A translator over `REPORT_NAMESPACE`, in `locale`. */
    t: WorkspaceTranslator;
    locale: Locale;
}

/** The wording for `locale`; an unsupported value reads as the default. */
export async function reportWording(locale: Locale = DEFAULT_LOCALE): Promise<ReportWording> {
    return { t: await workspaceTranslator(locale, REPORT_NAMESPACE), locale };
}

/**
 * The wording for a report nobody asked for in person (a campaign's closeout
 * evidence, a scheduled report): the workspace's default language. One that
 * cannot be read is no reason to produce nothing; the report is English and
 * the failure is logged.
 */
export async function workspaceReportWording(db: PrismaTx, tenantId: string): Promise<ReportWording> {
    let locale: Locale = DEFAULT_LOCALE;
    try {
        locale = await readWorkspaceLocale(db, tenantId);
    } catch (err) {
        logger.warn('report.workspace_locale_unreadable', {
            component: 'report',
            error: err instanceof Error ? err.message : String(err),
        });
    }
    return reportWording(locale);
}

/**
 * The exporter's language, from the same cookie the pages read
 * (`src/i18n.ts`). A request without one reads as the default.
 */
export function exporterLocale(req: { cookies?: { get(name: string): { value: string } | undefined } }): Locale {
    return resolveLocale(req.cookies?.get(LOCALE_COOKIE)?.value);
}

/** Catalogue text in the report's language; a person's own text as written. */
export function reportText(w: ReportWording, text: string): string;
export function reportText(w: ReportWording, text: string | null | undefined): string | null | undefined;
export function reportText(w: ReportWording, text: string | null | undefined): string | null | undefined {
    return localizeContentText(w.locale, text);
}

/**
 * Dates in the report's language, through the same formatters the pages use
 * (`dateFormattersFor`), so a PDF reads like the screen it came from. In UTC,
 * unless the report says its times are of a zone (`ReportMeta.timeZone`).
 */
export function reportDates(w: ReportWording, timeZone?: string) {
    const f = dateFormattersFor(w.locale);
    const at = (iso: string | Date) => (timeZone ? wallClockIn(new Date(iso), timeZone) : iso);
    return {
        dateTime: (iso: string | Date) => f.formatDateTime(at(iso)),
        dateTimeLong: (iso: string | Date) => f.formatDateTimeLong(at(iso)),
        dateShort: (iso: string | Date) => f.formatDateShort(at(iso)),
    };
}

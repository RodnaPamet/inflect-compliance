/**
 * Where an Infleqt Audit person's Help link goes (Infleqt Audit 5b, owner
 * decisions 184-187 of `docs/infleqt-audit-roadmap.md`).
 *
 * The guides are a section of the product's public help site, one folder for
 * the audit firm's people and one for the client's, and the link opens each
 * folder's first guide, in the language the person reads the product in. The
 * caller passes the locale it rendered with; one this build does not know
 * reads as English, as the product itself does.
 *
 * Pure and client-safe: an address, not a read. A unit test holds each
 * address to a guide the help site's manifest publishes, so moving a guide
 * without moving its link fails CI.
 */
import { resolveLocale, type Locale } from '@/lib/locale-constants';
import type { ProductEdition } from './edition';

/** The help site's own address (`site/scripts/astro-site.mjs`). */
export const HELP_SITE_ORIGIN = 'https://rodnapamet.github.io/inflect-compliance';

/** Where a language's guides live on the help site: English is at its root. */
const LANGUAGE_PATH: Record<Locale, string> = { en: '', bg: '/bg' };

/** The audit firm's guides: partners, managers and staff. */
export function auditFirmHelpUrl(locale: string): string {
    return `${HELP_SITE_ORIGIN}${LANGUAGE_PATH[resolveLocale(locale)]}/how-to/audit-firm/start-here/`;
}

/** The client's guides: the people at the audited company. */
export function auditClientHelpUrl(locale: string): string {
    return `${HELP_SITE_ORIGIN}${LANGUAGE_PATH[resolveLocale(locale)]}/how-to/audit-client/start-here/`;
}

/**
 * The Help link a product frame shows, or none. Only the audit edition has
 * one today: Inflect Compliance's frame carries no Help link, and adding one
 * is that product's decision, not this module's.
 */
export function frameHelpHref(edition: ProductEdition, locale: string): string | undefined {
    return edition === 'AUDIT' ? auditFirmHelpUrl(locale) : undefined;
}

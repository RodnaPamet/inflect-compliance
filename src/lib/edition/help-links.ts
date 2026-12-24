/**
 * Where an Infleqt Audit person's Help link goes (Infleqt Audit 5b, owner
 * decisions 184-187 of `docs/infleqt-audit-roadmap.md`).
 *
 * The guides are a section of the product's public help site, one folder for
 * the audit firm's people and one for the client's, and the link opens each
 * folder's first guide. They are written in English first; the Bulgarian
 * guides are a follow-up, and when they exist this module chooses the page by
 * the person's language.
 *
 * Pure and client-safe: an address, not a read. A unit test holds each
 * address to a guide the help site's manifest publishes, so moving a guide
 * without moving its link fails CI.
 */
import type { ProductEdition } from './edition';

/** The help site's own address (`site/scripts/astro-site.mjs`). */
export const HELP_SITE_ORIGIN = 'https://rodnapamet.github.io/inflect-compliance';

/** The audit firm's guides: partners, managers and staff. */
export const AUDIT_FIRM_HELP_URL = `${HELP_SITE_ORIGIN}/how-to/audit-firm/start-here/`;

/** The client's guides: the people at the audited company. */
export const AUDIT_CLIENT_HELP_URL = `${HELP_SITE_ORIGIN}/how-to/audit-client/start-here/`;

/**
 * The Help link a product frame shows, or none. Only the audit edition has
 * one today: Inflect Compliance's frame carries no Help link, and adding one
 * is that product's decision, not this module's.
 */
export function frameHelpHref(edition: ProductEdition): string | undefined {
    return edition === 'AUDIT' ? AUDIT_FIRM_HELP_URL : undefined;
}

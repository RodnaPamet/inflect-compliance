/**
 * НАП's own pages a screen links to (Inflect Business P31). A person opens
 * them; the product never does. Kept apart from the rules in `nap-payments.ts`,
 * so that no file that decides anything about money names an outside address.
 *
 * The payment codes there were read at
 * https://portal.nra.bg/api/payments/payments/payment-types on 2027-01-01.
 */

/** НАП's site, where its account is read, and its portal, for filing and for paying by card. */
export const NAP_SITE_URL = 'https://nra.bg';
export const NAP_PORTAL_URL = 'https://portal.nra.bg';

/**
 * The brakes of ERP's two look-ups (Inflect Business P30), a leaf module so a
 * rehearsal can hold one without touching what it stops.
 *
 * Both are ON since the owner's decision of 2027-01-01 (U33, D7 of the
 * Bulgarian company guide): Inflect may ask these two public services, which
 * need no login. Setting one back to `false` is the rollback. Either way it is
 * a reviewed one-line diff, never an environment variable or a workspace's
 * setting.
 *
 * - `ERP_VIES_LOOKUP_ACTIVE`: asking VIES about a VAT number. Two VAT numbers
 *   leave, the one asked about and the company's own, and nothing else.
 * - `ERP_ECB_RATES_ACTIVE`: reading the European Central Bank's published
 *   rates. Nothing leaves: it is the same file whoever asks.
 *
 * Off, every check and rate already held stays readable, a check somebody made
 * on VIES's own page is still written down, and a rate is still typed.
 *
 * @module lib/erp/checks/lookup-brake
 */
export const ERP_VIES_LOOKUP_ACTIVE = true;

export const ERP_ECB_RATES_ACTIVE = true;

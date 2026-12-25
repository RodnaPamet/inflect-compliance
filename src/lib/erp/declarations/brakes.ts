/**
 * WHAT HOLDS PAYROLL'S FILINGS BACK (Inflect Business P24).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so a test can mock this one
 * module with a getter and rehearse each state. Reviewed one-line diffs,
 * never environment variables or tenant settings.
 */

/**
 * `false` refuses to hand off a declaration or a certificate (409
 * `ERP_DECLARATION_DISPATCH_PAUSED`, nothing written). Preparing, approving,
 * reading and recording what an authority answered stay open, because a
 * recovery needs them. Nothing here sends by itself: a person files in the
 * authority's portal.
 */
export const ERP_DECLARATION_DISPATCH_ACTIVE: boolean = false;

/** `false` refuses new declarations and certificates (409 `ERP_DECLARATION_PREPARE_PAUSED`). */
export const ERP_DECLARATION_PREPARE_ACTIVE: boolean = true;

/** `false` refuses to propose what a declaration or a salary instruction owes for payment (409 `ERP_DECLARATION_PAYMENTS_PAUSED`). */
export const ERP_DECLARATION_PAYMENTS_ACTIVE: boolean = true;

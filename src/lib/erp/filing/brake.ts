/**
 * WHAT HOLDS TAX AND SAF-T FILINGS BACK (Inflect Business P19).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so a test can mock this one
 * module with a getter and rehearse each state. Reviewed one-line diffs,
 * never environment variables or tenant settings.
 */

/**
 * `false` refuses the step that starts a filing attempt (409
 * `ERP_FILING_DISPATCH_PAUSED`, nothing written). Preparing, checking,
 * approving, downloading and recording what the authority answered stay open,
 * because the recovery needs them. Nothing here sends by itself: the only
 * channel is a person's own handoff to the authority's portal.
 */
export const ERP_FILING_DISPATCH_ACTIVE: boolean = false;

/**
 * Whether НАП's own checking of a SAF-T file has been seen to agree with
 * ours (U11). `UNRESOLVED` refuses to hand a SAF-T file off (409
 * `ERP_SAFT_VALIDATOR_UNVERIFIED`): the file is checked against the published
 * schema and rules, which is not the same as being accepted.
 */
export const SAFT_VALIDATOR_STATUS: 'UNRESOLVED' | 'VERIFIED' = 'UNRESOLVED';

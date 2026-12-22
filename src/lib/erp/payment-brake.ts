/**
 * The payment brakes (Inflect Business P21), a leaf module so a rehearsal can
 * hold one without touching what it stops.
 *
 * `ERP_PAYMENT_RELEASE_ACTIVE` false freezes the release of new batches:
 * nothing leaves, whoever approved it. Reading what a bank said, recording a
 * notice, holding, settling and the forecast continue, because that is how a
 * batch already sent is reconciled.
 *
 * `ERP_LIVE_PAYMENTS_ACTIVE` false makes every file a TEST file (its paying
 * account and message id are a test bank's) and every provider request a test
 * one. It is a constant and not a setting, and the database holds the same
 * (`ErpPaymentDispatch_test_only`): a real payment waits for the owner's bank
 * and provider decision (U12), a migration and a reviewed diff.
 *
 * @module lib/erp/payment-brake
 */
export const ERP_PAYMENT_RELEASE_ACTIVE = true;

export const ERP_LIVE_PAYMENTS_ACTIVE = false;

/**
 * Issuing invoices through an accounting connection (Inflect Business P07.3):
 * the brake and the grace period, in a leaf module of their own so a rehearsal
 * or a test can hold them without editing the usecase.
 */

/**
 * The brake on issuing. While false, no issue attempt starts on any connection
 * (409 `CRM_ACCOUNTING_WRITES_PAUSED`); reading the book, the attempts already
 * made, and reconciling an unknown attempt all continue. Turning it off is the
 * rollback "switch to manual review, stop provider writes": every reference
 * and every pending attempt is kept.
 */
export const CRM_ACCOUNTING_WRITES_ACTIVE = true;

/**
 * How long an attempt may stay "being sent" before it reads as UNKNOWN. A
 * request is sent and settled within one command, so an attempt still being
 * sent after this long belongs to a caller that stopped (a crash, a lost
 * worker): from then on it may be reconciled, and still blocks a new attempt.
 */
export const CRM_INVOICE_DISPATCH_GRACE_MS = 120_000;

/**
 * The brakes of ERP's employment records (Inflect Business P22), source
 * constants a reviewed one-line diff turns off.
 *
 * Off, each refuses NEW work only: records already handed off keep their
 * results and protocols, approved hours stay readable, and a month already
 * approved stays approved.
 *
 * @module lib/erp/hr/brakes
 */

/** Handing an Employment Register record to the portal operator. */
export const ERP_EMPLOYMENT_HANDOFF_ACTIVE: boolean = true;

/** Approving a month's time for payroll. */
export const ERP_TIME_APPROVAL_ACTIVE: boolean = true;

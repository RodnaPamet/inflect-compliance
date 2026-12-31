/**
 * The brakes of ERP's payroll (Inflect Business P23), source constants a
 * reviewed one-line diff turns off.
 *
 * Off, each refuses NEW work only. Approved payslips are always kept, read and
 * verified, and a run already approved or posted stays as it is.
 *
 * @module lib/erp/payroll/brakes
 */

/** Calculating a month's pay: a new run or a correction. */
export const ERP_PAYROLL_PREPARE_ACTIVE: boolean = true;

/** Writing salary instructions when a run is approved, and handing them on. */
export const ERP_PAYROLL_PAYOUT_ACTIVE: boolean = true;

/** Producing the source figures of НАП's declarations 1 and 6. */
export const ERP_PAYROLL_DECLARATIONS_ACTIVE: boolean = true;

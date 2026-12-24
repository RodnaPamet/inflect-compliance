/**
 * The supplier bill intake brakes (Inflect Business P16.2). A leaf module, so
 * a rehearsal can hold them without editing the usecase.
 *
 * `ERP_BILL_INTAKE_ACTIVE` stops new captures and approvals while bills are
 * recovered; what was captured stays readable and is never changed.
 *
 * `ERP_EXTERNAL_OCR_ACTIVE` is the activation of an external OCR provider. An
 * OCR provider receives supplier documents and is a new sub-processor, so it
 * is switched on only after the notice window in
 * docs/sub-processor-change-policy.md has closed, by a reviewed diff. No
 * external provider is built: while it is false the in-process synthetic
 * provider reads every document, and while it is true capture is refused.
 */
export const ERP_BILL_INTAKE_ACTIVE: boolean = true;

export const ERP_EXTERNAL_OCR_ACTIVE: boolean = false;

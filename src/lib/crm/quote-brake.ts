/**
 * The brake on presenting and accepting quotes (Inflect Business P06.2; the
 * phase's rollback is "disable new presentations and acceptance").
 *
 * While false, a PRESENT or ACCEPT decision is refused with 409
 * `CRM_QUOTE_PRESENTATION_PAUSED` before anything is written; drafts,
 * submissions, approvals, returns, declines and every read go on, and every
 * revision already presented or accepted stays readable. A leaf module with
 * no imports, so a rehearsal can hold it without editing the usecase, and
 * setting it back is a reviewed one-line diff.
 */
export const CRM_QUOTE_PRESENTATION_ACTIVE = true;

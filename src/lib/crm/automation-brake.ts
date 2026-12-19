/**
 * The brake on CRM's automation rules (Inflect Business P11.3a). A leaf
 * module, so a rehearsal can hold it without editing the sweep.
 *
 * `CRM_AUTOMATION_ACTIVE` false stops every CRM rule from firing: the sweep
 * records each enabled rule's run as BRAKE and emits nothing, and an event
 * already queued creates no follow-up (the handler answers `BRAKE`). It never
 * stops reading a rule, its revisions, its runs or its firings, nor pausing,
 * editing or previewing one, and it removes nothing a rule already created.
 */
export const CRM_AUTOMATION_ACTIVE = true;

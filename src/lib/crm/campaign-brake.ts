/**
 * The brake on campaign dispatch (Inflect Business P09.2a2). While it is
 * false, no campaign starts or resumes, and a campaign already sending pauses
 * itself (`DISPATCH_STOPPED`) at its next batch, before it claims anybody. A
 * recipient already claimed stays claimed, unsent, until the campaign
 * resumes, and a cancellation still settles it. Reading, reporting and
 * opt-out pushes go on.
 *
 * A leaf module, so a rehearsal can hold it without editing the dispatcher.
 */
export const CRM_CAMPAIGN_DISPATCH_ACTIVE = true;

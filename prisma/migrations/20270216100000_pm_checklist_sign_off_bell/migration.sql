-- Islestone module A33d: a checklist section's sign-off, asked of a person in the bell and by email at once.
-- `PM_CHECKLIST_SIGN_OFF_REQUESTED` came in 20270119110000 and 20270119110100. Only `pm` changes.

-- The list equals the `immediate` types of `src/lib/modules/pm/notification-preferences.ts`.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE', 'PM_WORK_ITEM_COMMENTED', 'PM_CHECKLIST_SIGN_OFF_REQUESTED'));

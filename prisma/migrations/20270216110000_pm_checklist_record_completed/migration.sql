-- Islestone module A33e: a completed checklist record, told in the bell and by email at once, its PDF attached.
-- `PM_CHECKLIST_RECORD_COMPLETED` came in 20270119110000 and 20270119110100. Only `pm` changes.

-- The list equals the `immediate` types of `src/lib/modules/pm/notification-preferences.ts`.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE', 'PM_WORK_ITEM_COMMENTED', 'PM_CHECKLIST_SIGN_OFF_REQUESTED', 'PM_CHECKLIST_RECORD_COMPLETED'));

-- The daily digest carries no file, so a type whose email does is never taken in it: the `noDaily` types of the same list.
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_no_daily_types"
    CHECK ("emailDelivery" <> 'DAILY' OR "type" NOT IN ('PM_CHECKLIST_RECORD_COMPLETED'));

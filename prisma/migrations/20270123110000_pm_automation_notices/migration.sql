-- Islestone module A35c: what a member may choose about a rule's own notice and the
-- three bells about rules, and when an hour's bell about a limit was rung
-- (Islestone's sub-phase 5.1a, same licensor; its owner decisions 622, 624, 631 and
-- 638).
--
-- The two CHECKs on the members' choices are made again with the new types: a rule's
-- notice may be mailed at once; a rule on hold, a limit reached and rules whose maker
-- left are told in the bell alone. No stored row can fail them: no page has offered a
-- choice for a type that did not exist.
--
-- The column is nullable and new, on a table the previous release writes by name, so
-- both releases run beside each other. The table's grants and policies are the
-- table's and cover it.

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE'));

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT') OR "emailDelivery" = 'OFF');

ALTER TABLE "pm"."TenantAutomationUsage" ADD COLUMN "limitBellAt" TIMESTAMP(3);

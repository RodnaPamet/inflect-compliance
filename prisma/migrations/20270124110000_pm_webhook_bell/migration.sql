-- Islestone module A37d: a webhook put on hold is told in the bell alone, never by
-- email (Islestone's owner decision 656, same licensor). The CHECK on the members'
-- choices is made again with the new type.
--
-- No stored row can fail it: no page has offered a choice for a type that did not
-- exist, and the previous release still offers none.

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT', 'PM_WEBHOOK_HELD') OR "emailDelivery" = 'OFF');

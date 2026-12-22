-- Islestone module A31b: a file held by the malware check, or that could not be
-- checked, is told in the bell alone, never by email (Islestone's owner decision
-- 462, same licensor), as a calendar change not applied is (A18b). The CHECK on
-- the members' choices is made again with the four types.
--
-- No stored row can fail it: the preferences page has offered no choice for the
-- two types until now, and the previous release still offers none.

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED') OR "emailDelivery" = 'OFF');

-- Islestone module A18b: a day a member moved in their own calendar and that was
-- not applied is told in the bell alone, never by email (Islestone's owner
-- decision 230, same licensor), as time off another person changed is (A21a).
-- The CHECK on the members' choices is made again with both types.
--
-- No stored row can fail it: the preferences page has offered no choice for the
-- type until now, and the previous release still offers none.

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED') OR "emailDelivery" = 'OFF');

-- Islestone module A13d: a review joins each member's notification choices
-- (Islestone's migration 20261208120600_reviews, same licensor; its owner
-- decision 161), in the `pm` schema.
--
-- "At once" is offered for a review asked of a person and for an item
-- returned, as for an assignment, so the CHECK A12e wrote is made again with
-- both. The client-safe list is `src/lib/modules/pm/notification-preferences.ts`,
-- held equal to the newest migration that writes this CHECK by
-- tests/unit/pm/notification-preferences.test.ts. No stored row breaks it:
-- it only allows more.
ALTER TABLE "pm"."PmNotificationPreference"
    DROP CONSTRAINT "PmNotificationPreference_immediate_types",
    ADD CONSTRAINT "PmNotificationPreference_immediate_types"
        CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED'));

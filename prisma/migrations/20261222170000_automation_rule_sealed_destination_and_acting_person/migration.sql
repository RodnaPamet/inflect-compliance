-- Two nullable columns on "AutomationRule". No row is changed here.
--
-- "webhookDestinationEncrypted": a WEBHOOK rule's address and header values,
-- sealed by the application's field encryption under the workspace's key. SQL
-- cannot produce that ciphertext, so existing rows are sealed by the
-- application: on their next edit, or by the daily data-lifecycle job.
-- NULL on a WEBHOOK rule means its values are still in "actionConfigJson",
-- and every reader handles both.
--
-- "decidedByUserId": the person a rule acts as, once somebody other than its
-- author has decided what it does. NULL means the author ("createdByUserId"),
-- so every existing rule keeps acting as it does today. No foreign key, like
-- the two person columns beside it.

ALTER TABLE "AutomationRule"
    ADD COLUMN "webhookDestinationEncrypted" TEXT,
    ADD COLUMN "decidedByUserId" TEXT;

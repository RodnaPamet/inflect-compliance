-- The bell gains read and done times (owner decision 812; pull request P9 of
-- docs/inflect-business/islestone-module.md): `readAt`, when the person read
-- the row, and `archivedAt`, when they marked it done (Islestone's Inbox
-- "Done"; ADR 0006 there bans "Archived" as a word on screen, not in a column).
--
-- `read` stays: every reader and the one writer (`NotificationRepository
-- .markAsRead`) use it, and a container on the previous release keeps writing
-- it during the roll. So `readAt` follows `read` by trigger, whoever writes:
-- set to now when a row becomes read without one, cleared when it becomes
-- unread. Existing read rows take their creation time, the only time known.
-- The CHECK then holds the pair together for every writer.
--
-- Rollback: the columns, the trigger and the CHECK can be dropped; nothing
-- else reads them before the module's Inbox (A12).
ALTER TABLE "Notification" ADD COLUMN "readAt" TIMESTAMP(3);
ALTER TABLE "Notification" ADD COLUMN "archivedAt" TIMESTAMP(3);

UPDATE "Notification" SET "readAt" = "createdAt" WHERE "read" AND "readAt" IS NULL;

CREATE OR REPLACE FUNCTION notification_read_at_follows_read() RETURNS trigger AS $$
BEGIN
    IF NEW."read" AND NEW."readAt" IS NULL THEN
        NEW."readAt" := CURRENT_TIMESTAMP;
    ELSIF NOT NEW."read" THEN
        NEW."readAt" := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS notification_read_at_follows_read ON "Notification";
CREATE TRIGGER notification_read_at_follows_read
    BEFORE INSERT OR UPDATE OF "read", "readAt" ON "Notification"
    FOR EACH ROW EXECUTE FUNCTION notification_read_at_follows_read();

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_read_at_with_read"
    CHECK ("read" = ("readAt" IS NOT NULL));

-- The bell lists a person's rows that are not done.
CREATE INDEX "Notification_tenantId_userId_archivedAt_idx" ON "Notification"("tenantId", "userId", "archivedAt");

-- Islestone module A38a: an email's `Reply-To` (Islestone's
-- `NotificationOutbox.replyTo`, same licensor). Platform's outbox had none, and
-- a comment by email is a reply. Nullable with no default, so no row is
-- rewritten, the release before this one goes on writing rows without it, and
-- every email that names no `Reply-To` is sent as before.
--
-- Rollback: ALTER TABLE "NotificationOutbox" DROP COLUMN "replyTo";
ALTER TABLE "NotificationOutbox" ADD COLUMN "replyTo" TEXT;

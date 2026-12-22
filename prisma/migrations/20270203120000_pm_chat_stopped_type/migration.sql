-- Islestone module A38b: the bell of a Slack connection that Slack stopped.
-- Alone in its migration: a new enum value is not usable in the transaction
-- that adds it, and the next migration's CHECK names it.
ALTER TYPE "public"."NotificationType" ADD VALUE IF NOT EXISTS 'PM_CHAT_CONNECTION_STOPPED';

-- Islestone module A38e: the bell of a Slack channel that takes no more posts.
-- Alone in its migration: a new enum value is not usable in the transaction
-- that adds it, and the next migration's CHECK names it.
ALTER TYPE "public"."NotificationType" ADD VALUE IF NOT EXISTS 'PM_CHAT_CHANNEL_REMOVED';

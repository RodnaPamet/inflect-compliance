-- Inflect Business P10.1: the account timeline's facts about sales orders.
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's code writes them.
-- Nothing writes them until that code ships, and no workspace in production
-- holds CRM.
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_CREATED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_CONFIRMED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_CANCELLED';

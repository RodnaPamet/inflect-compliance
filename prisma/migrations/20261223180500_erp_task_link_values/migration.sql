-- Inflect Business P25 (decision U23: one task engine across every module).
--
-- Three link types an ERP task will carry. A Prisma client meeting an enum
-- value it was not generated with fails the whole read, so the values, and
-- every reader and refusal that must know them, ship a deploy before anything
-- writes one: P25.1b opens purchase order tasks, P25.2b stock exception tasks
-- and P25.1c reorder tasks.

ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER';
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'STOCK_EXCEPTION';
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'REORDER_PROPOSAL';

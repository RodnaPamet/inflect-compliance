-- Inflect Business P10.2: the values the stock mirror writes.
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's checks and code name
-- them. FULFILMENT is a sales order's step when a delivery or return read
-- from the stock provider moves it; ORDER_DELIVERED and ORDER_RETURNED are
-- the account timeline's facts about those movements. Nothing writes them
-- until that code ships, and no workspace in production holds CRM.
ALTER TYPE "CrmSalesOrderEventKind" ADD VALUE IF NOT EXISTS 'FULFILMENT';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_DELIVERED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_RETURNED';

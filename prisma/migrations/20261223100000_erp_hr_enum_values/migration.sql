-- Inflect Business P22: two values the employment records use, added before
-- the tables that name them (PostgreSQL does not let a value be used in the
-- transaction that adds it).
--
-- Additive. No row holds either value until an ERP employment usecase writes
-- one, so an older container never reads a value it does not know.
--
-- FORWARD-ONLY. A rollback of the application leaves the values unused.
ALTER TYPE "ErpFilingService" ADD VALUE IF NOT EXISTS 'EMPLOYMENT_REGISTER';
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'EMPLOYMENT';

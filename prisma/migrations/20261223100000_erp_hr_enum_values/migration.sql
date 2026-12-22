-- Inflect Business P22: two values the employment records use, added before
-- the tables that name them (PostgreSQL does not let a value be used in the
-- transaction that adds it).
--
-- Additive, and deployed BEFORE the code that writes either value: a container
-- whose client was generated without a value fails every read of a row holding
-- it, so this release must be running everywhere before the employment
-- usecases ship in a later one.
--
-- FORWARD-ONLY. A rollback of the application leaves the values unused.
ALTER TYPE "ErpFilingService" ADD VALUE IF NOT EXISTS 'EMPLOYMENT_REGISTER';
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'EMPLOYMENT';

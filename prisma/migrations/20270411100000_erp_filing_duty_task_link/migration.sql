-- The task link of a duty with a date (Inflect Business P30). By itself,
-- because Postgres does not let a transaction use an enum value it added.
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'FILING_DUTY';

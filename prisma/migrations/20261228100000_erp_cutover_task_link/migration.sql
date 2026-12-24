-- Inflect Business P27: a line of a cutover's checklist, as what a task is
-- about.
--
-- Additive, and deployed BEFORE the code that writes the value: a container
-- whose client was generated without it fails every read of a row holding it.
--
-- FORWARD-ONLY. A rollback of the application leaves the value unused.
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'CUTOVER_ITEM';

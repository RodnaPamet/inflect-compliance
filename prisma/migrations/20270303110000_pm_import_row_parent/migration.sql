-- Islestone module f4: which staged row an import's row is a sub-item of, as the
-- check found it, in the `pm` schema. One new nullable column; nothing that is
-- there is changed, so the previous release runs beside it without noticing: it
-- stages rows without the column, and the import then finds a parent by the name
-- its cell gives, as before.
--
-- A file may name a parent by its title alone (Asana's export does), which only
-- the check, that reads every row, can tell apart from another row of that title.
-- The value is the parent's identity in the source, which `sourceEntityId` holds
-- in the clear for every row already; the title stays in the encrypted payload.
--
-- Tests: tests/integration/pm-import-csv.test.ts.

-- AlterTable
ALTER TABLE "pm"."ImportStagedEntity" ADD COLUMN "parentSourceEntityId" TEXT;

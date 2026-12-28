-- 6.3e2 (owner decision 858): an agent never writes on an item from outside
-- without a person, so an item has to say for good that its first words came
-- from there. A decided request is deleted after 90 days, and an import's
-- record points at another item once the first is undone and made anew: neither
-- answers for an item that is still there.

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "fromOutside" BOOLEAN NOT NULL DEFAULT false;

-- The items made before the column: what a request became, and what an import made.
UPDATE "pm"."WorkItem" i SET "fromOutside" = true
 WHERE EXISTS (SELECT 1 FROM "pm"."IntakeRequest" r WHERE r."tenantId" = i."tenantId" AND r."workItemId" = i."id")
    OR EXISTS (SELECT 1 FROM "pm"."ImportedEntity" e WHERE e."tenantId" = i."tenantId" AND e."recordId" = i."id" AND e."entityKind" = 'WORK_ITEM')
    OR EXISTS (SELECT 1 FROM "pm"."ImportedChange" c WHERE c."tenantId" = i."tenantId" AND c."workItemId" = i."id");

-- What a repeat copied from one of those, a copy of a copy too, and the
-- sub-items beneath such a copy: which of them came with it is not recorded.
WITH RECURSIVE copied AS (
    SELECT i."id", i."tenantId"
      FROM "pm"."WorkItem" i
      JOIN "pm"."WorkItemRecurrence" r ON r."id" = i."recurrenceId" AND r."tenantId" = i."tenantId"
      JOIN "pm"."WorkItem" s ON s."id" = r."sourceWorkItemId" AND s."tenantId" = r."tenantId"
     WHERE s."fromOutside"
    UNION
    SELECT i."id", i."tenantId"
      FROM copied c
      JOIN "pm"."WorkItemRecurrence" r ON r."sourceWorkItemId" = c."id" AND r."tenantId" = c."tenantId"
      JOIN "pm"."WorkItem" i ON i."recurrenceId" = r."id" AND i."tenantId" = r."tenantId"
)
UPDATE "pm"."WorkItem" i SET "fromOutside" = true
  FROM copied c
 WHERE i."tenantId" = c."tenantId" AND (i."id" = c."id" OR i."parentId" = c."id") AND NOT i."fromOutside";

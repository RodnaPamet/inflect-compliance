-- 6.3e2: an item whose writer names no mark counts as from outside.
--
-- The column was added with DEFAULT false, so an item made by a build that does
-- not know it (an older container during a rolling update, or after a rollback)
-- counted as Inflect's own, and an agent could write on it without a person.
-- From here the default is TRUE, and Inflect's one create seam names the value
-- on every item it makes, so only it can say false.
ALTER TABLE "pm"."WorkItem" ALTER COLUMN "fromOutside" SET DEFAULT true;

-- What an older build made since the column came, from a request or an import,
-- read again as the first migration read it. The same statements: they only
-- ever set true, so running them twice changes nothing more.
UPDATE "pm"."WorkItem" i SET "fromOutside" = true
 WHERE NOT i."fromOutside" AND (
       EXISTS (SELECT 1 FROM "pm"."IntakeRequest" r WHERE r."tenantId" = i."tenantId" AND r."workItemId" = i."id")
    OR EXISTS (SELECT 1 FROM "pm"."ImportedEntity" e WHERE e."tenantId" = i."tenantId" AND e."recordId" = i."id" AND e."entityKind" = 'WORK_ITEM')
    OR EXISTS (SELECT 1 FROM "pm"."ImportedChange" c WHERE c."tenantId" = i."tenantId" AND c."workItemId" = i."id"));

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

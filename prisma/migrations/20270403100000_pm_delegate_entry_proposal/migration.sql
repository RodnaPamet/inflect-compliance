-- 6.3e2 once more, word for word: while the release that added the mark was put
-- out, the one before it still made items, of requests, imports and repeats, that
-- say nothing of where they came from. It is gone now, so this is the last time.
--
-- Before the index: a hand-over holds its item and then writes the entry, and the
-- index keeps entries from being written. The other way round each could wait for the other.
UPDATE "pm"."WorkItem" i SET "fromOutside" = true
 WHERE EXISTS (SELECT 1 FROM "pm"."IntakeRequest" r WHERE r."tenantId" = i."tenantId" AND r."workItemId" = i."id")
    OR EXISTS (SELECT 1 FROM "pm"."ImportedEntity" e WHERE e."tenantId" = i."tenantId" AND e."recordId" = i."id" AND e."entityKind" = 'WORK_ITEM')
    OR EXISTS (SELECT 1 FROM "pm"."ImportedChange" c WHERE c."tenantId" = i."tenantId" AND c."workItemId" = i."id");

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

-- H7: the server names each proposal of an agent in its session, once, as it is
-- queued, and whatever carries the proposal out asks which session that was.
--
-- Not unique. Until now an agent with a key of its own could name one proposal
-- twice, those entries stay (they are write-once), and a release from before this
-- one still writes for some minutes. That a proposal is named once from here on is
-- kept by the session's row, which whoever adds an entry holds first
-- (`DelegateRepository.namedIn`).
CREATE INDEX "DelegateEntry_proposal" ON "pm"."DelegateEntry"("tenantId", "proposalId")
 WHERE "proposalId" IS NOT NULL;

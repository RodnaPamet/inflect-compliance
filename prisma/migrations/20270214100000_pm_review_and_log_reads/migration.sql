-- Islestone module A41d: the indexes the lists' review mark, "To review" and
-- the execution log read, in the `pm` schema. Indexes only, five dropped and
-- four made, on the module's own tables. A write to one of them waits while its
-- index is built; the release before this one reads as before, only more.
--
-- Equality on an enum is not LEAKPROOF, so under row-level security it is never
-- an index condition: PostgreSQL searches `("tenantId", "status", …)` on the
-- workspace alone and reads every row of it. Four indexes name a status so. Each
-- is dropped; where a read was asking for it, an index that states the condition
-- in its predicate, or one on what the read does search, takes its place. The
-- reads write the status as a literal, because Prisma's
-- `CAST($1::text AS …)` proves no predicate (migration 20270212100000).
--
-- Measured on the seeded workspace of 10,000 items (docs/inflect-business/
-- islestone-module.md, "As built (A41d)").

-- An item's rounds, for the mark of every item a list shows. A hash index, because
-- PostgreSQL 16 walks a b-tree from its root for each id asked: three pages an item
-- in a workspace of 100,000 items, whether the item has a review or not. This is one
-- page an item and stays one. A workspace's rounds are read by the unique
-- `("tenantId", "workItemId", "number")`.
DROP INDEX "pm"."WorkItemReviewRound_tenantId_status_idx";
CREATE INDEX "WorkItemReviewRound_workItemId_idx" ON "pm"."WorkItemReviewRound" USING HASH ("workItemId");

-- A person's rows still asked, from the index alone: every read that names a
-- reviewer asks for `outcome` and `withdrawnAt` NULL, and the index it replaces
-- held no `outcome`, so it led to every row the person had answered.
DROP INDEX "pm"."WorkItemReviewer_tenantId_userId_withdrawnAt_idx";
CREATE INDEX "WorkItemReviewer_asked_idx" ON "pm"."WorkItemReviewer"("tenantId", "userId", "withdrawnAt", "outcome", "stepId", "workItemId");

-- The open steps, a fraction of all.
DROP INDEX "pm"."WorkItemReviewStep_tenantId_status_dueOn_idx";
CREATE INDEX "WorkItemReviewStep_open" ON "pm"."WorkItemReviewStep"("tenantId", "id") WHERE "status" = 'OPEN';

-- The execution log filtered by a status: what did not succeed, newest first.
DROP INDEX "pm"."PmAutomationExecution_tenantId_status_startedAt_idx";
CREATE INDEX "PmAutomationExecution_not_succeeded" ON "pm"."PmAutomationExecution"("tenantId", "createdAt" DESC, "id" DESC, "status") WHERE "status" <> 'SUCCEEDED';

-- A webhook's log is walked by `("tenantId", "webhookId", "createdAt" DESC, "id")`,
-- filtered by a status or not; nothing ever read this one.
DROP INDEX "pm"."WebhookDelivery_tenantId_webhookId_status_createdAt_idx";

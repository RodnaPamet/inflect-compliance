-- P16.H (owner decision, 2026-12-22): a queued due reminder whose amount
-- changed before delivery is withdrawn, and another stating the new amount
-- takes its place at the same stage. So one item and stage may hold any
-- number of reminders withdrawn as AMOUNT_CHANGED, and still at most one of
-- every other kind: queued, sent, or withdrawn because it was settled or
-- disputed. Prisma cannot spell a partial index; the schema carries the
-- plain one beside it.

DROP INDEX "ErpDueReminder_tenantId_openItemId_reminderStage_key";
CREATE INDEX "ErpDueReminder_tenantId_openItemId_reminderStage_idx" ON "ErpDueReminder"("tenantId", "openItemId", "reminderStage");
CREATE UNIQUE INDEX "ErpDueReminder_one_per_item_and_stage" ON "ErpDueReminder"("tenantId", "openItemId", "reminderStage")
    WHERE "withdrawnReason" IS DISTINCT FROM 'AMOUNT_CHANGED';

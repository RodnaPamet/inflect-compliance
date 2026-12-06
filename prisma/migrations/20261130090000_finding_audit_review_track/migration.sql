-- The audit team's review track on findings (#6036, owner decisions 2026-11-30).
--
-- One auditor prepares a finding raised in an audit, another reviews it:
-- Draft → Prepared → Reviewed, beside the remediation `status`, which is
-- unchanged. A reviewed finding stays in its cycle; Step 7b copies it into the
-- next cycle (`auditCycleId`, `carriedForwardFromId`).
--
-- ─── Rolling-deploy safety ──────────────────────────────────────────
--
-- A NEW enum type and NULLABLE columns, so no running container is touched:
-- an old container's Prisma client neither selects the new columns nor meets
-- the new type, and no existing row changes (every new column is NULL). This
-- is not an `ADD VALUE` to an existing enum, so it needs no two-deploy split.
--
-- ─── Keys ───────────────────────────────────────────────────────────
--
-- `auditCycleId` is the composite, tenant-carrying FK `Audit.auditCycleId`
-- uses, column-scoped SET NULL so purging a cycle nulls only the pointer (a
-- plain SET NULL would null `tenantId` and abort with 23502). The user ids and
-- `carriedForwardFromId` are plain ids, as `verifiedBy` is: the record of a
-- finding outlives the people and the original it names.
--
-- ─── Rollback ───────────────────────────────────────────────────────
--
-- Forward-fix only. A reverted application leaves nullable columns nobody
-- reads, and the old image works unchanged.

CREATE TYPE "FindingReviewState" AS ENUM ('DRAFT', 'PREPARED', 'REVIEWED');

ALTER TABLE "Finding"
    ADD COLUMN "reviewState" "FindingReviewState",
    ADD COLUMN "raisedByUserId" TEXT,
    ADD COLUMN "preparedByUserId" TEXT,
    ADD COLUMN "preparedAt" TIMESTAMP(3),
    ADD COLUMN "reviewedByUserId" TEXT,
    ADD COLUMN "reviewedAt" TIMESTAMP(3),
    ADD COLUMN "reviewNotes" TEXT,
    ADD COLUMN "auditCycleId" TEXT,
    ADD COLUMN "carriedForwardFromId" TEXT;

-- The reviewer is never the preparer (owner decision): held for every writer.
ALTER TABLE "Finding"
    ADD CONSTRAINT "Finding_reviewer_is_not_preparer"
    CHECK ("reviewedByUserId" IS NULL OR "preparedByUserId" IS NULL OR "reviewedByUserId" <> "preparedByUserId");

ALTER TABLE "Finding"
    ADD CONSTRAINT "Finding_auditCycleId_tenantId_fkey"
    FOREIGN KEY ("auditCycleId", "tenantId") REFERENCES "AuditCycle"("id", "tenantId")
    ON UPDATE CASCADE ON DELETE SET NULL ("auditCycleId");

CREATE INDEX "Finding_tenantId_auditCycleId_idx" ON "Finding"("tenantId", "auditCycleId");
CREATE INDEX "Finding_tenantId_reviewState_idx" ON "Finding"("tenantId", "reviewState");

-- One copy per original: a retried roll-forward cannot copy a finding twice.
CREATE UNIQUE INDEX "Finding_tenantId_carriedForwardFromId_key"
    ON "Finding"("tenantId", "carriedForwardFromId")
    WHERE "carriedForwardFromId" IS NOT NULL;

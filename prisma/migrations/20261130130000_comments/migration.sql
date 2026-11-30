-- Auditor step 8 (#6037; owner decisions 2026-11-30) — comments on controls,
-- evidence, findings and audit checklist items.
--
-- One table, one row per comment, on exactly one item. A top-level comment
-- (`parentId` NULL) starts a discussion thread; a reply names its thread's
-- top-level comment, one level deep. The only writer is
-- src/app-layer/usecases/comments.ts; the rules below hold for every writer.
--
-- ROLLING-DEPLOY SAFETY. Additive only: a new table, and a unique index on
-- AuditChecklistItem(id, tenantId) — `id` is already the primary key, so the
-- pair is unique by construction and the build cannot fail. A previous image
-- never reads the table.

-- CreateIndex — the composite key Comment.(auditChecklistItemId, tenantId) names.
CREATE UNIQUE INDEX "AuditChecklistItem_id_tenantId_key" ON "AuditChecklistItem"("id", "tenantId");

-- CreateTable
CREATE TABLE "Comment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "controlId" TEXT,
    "evidenceId" TEXT,
    "findingId" TEXT,
    "auditChecklistItemId" TEXT,
    "parentId" TEXT,
    "body" TEXT,
    "authorUserId" TEXT NOT NULL,
    "editedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "removedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Comment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Comment_tenantId_controlId_createdAt_idx" ON "Comment"("tenantId", "controlId", "createdAt");

-- CreateIndex
CREATE INDEX "Comment_tenantId_evidenceId_createdAt_idx" ON "Comment"("tenantId", "evidenceId", "createdAt");

-- CreateIndex
CREATE INDEX "Comment_tenantId_findingId_createdAt_idx" ON "Comment"("tenantId", "findingId", "createdAt");

-- CreateIndex
CREATE INDEX "Comment_tenantId_auditChecklistItemId_createdAt_idx" ON "Comment"("tenantId", "auditChecklistItemId", "createdAt");

-- CreateIndex
CREATE INDEX "Comment_tenantId_parentId_idx" ON "Comment"("tenantId", "parentId");

-- CreateIndex
CREATE UNIQUE INDEX "Comment_id_tenantId_key" ON "Comment"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_controlId_tenantId_fkey" FOREIGN KEY ("controlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_findingId_tenantId_fkey" FOREIGN KEY ("findingId", "tenantId") REFERENCES "Finding"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_auditChecklistItemId_tenantId_fkey" FOREIGN KEY ("auditChecklistItemId", "tenantId") REFERENCES "AuditChecklistItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_parentId_tenantId_fkey" FOREIGN KEY ("parentId", "tenantId") REFERENCES "Comment"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- Exactly one target, and a removed comment carries no text
-- ═══════════════════════════════════════════════════════════════════
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_exactly_one_target"
    CHECK (num_nonnulls("controlId", "evidenceId", "findingId", "auditChecklistItemId") = 1);

-- NULL-ness only: `body` is ciphertext at rest, and a CHECK on its value
-- would refuse what the encryption extension writes.
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_removed_has_no_body"
    CHECK (("removedAt" IS NULL) = ("body" IS NOT NULL));

ALTER TABLE "Comment" ADD CONSTRAINT "Comment_not_its_own_parent"
    CHECK ("parentId" IS NULL OR "parentId" <> "id");

-- ═══════════════════════════════════════════════════════════════════
-- The shape of a thread
-- ═══════════════════════════════════════════════════════════════════
-- A reply's parent is a TOP-LEVEL comment on the SAME item (one level deep,
-- one item per thread). The item, the parent, the author and the tenant
-- never change after insert, and a removal is never undone.
CREATE OR REPLACE FUNCTION comment_reply_shape() RETURNS trigger AS $$
DECLARE
    parent_row "Comment"%ROWTYPE;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
           OR NEW."parentId" IS DISTINCT FROM OLD."parentId"
           OR NEW."authorUserId" IS DISTINCT FROM OLD."authorUserId"
           OR NEW."controlId" IS DISTINCT FROM OLD."controlId"
           OR NEW."evidenceId" IS DISTINCT FROM OLD."evidenceId"
           OR NEW."findingId" IS DISTINCT FROM OLD."findingId"
           OR NEW."auditChecklistItemId" IS DISTINCT FROM OLD."auditChecklistItemId" THEN
            RAISE EXCEPTION 'COMMENT_IMMUTABLE: a comment''s item, thread, author and tenant never change'
                USING ERRCODE = 'P0001';
        END IF;
        IF OLD."removedAt" IS NOT NULL AND NEW."removedAt" IS NULL THEN
            RAISE EXCEPTION 'COMMENT_REMOVAL_FINAL: a removed comment is never restored'
                USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."parentId" IS NOT NULL THEN
        SELECT * INTO parent_row FROM "Comment"
         WHERE "id" = NEW."parentId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMENT_PARENT_MISSING: a reply names a comment of its own tenant'
                USING ERRCODE = 'P0001';
        END IF;
        IF parent_row."parentId" IS NOT NULL THEN
            RAISE EXCEPTION 'COMMENT_REPLY_DEPTH: a reply answers a top-level comment, one level deep'
                USING ERRCODE = 'P0001';
        END IF;
        IF parent_row."controlId" IS DISTINCT FROM NEW."controlId"
           OR parent_row."evidenceId" IS DISTINCT FROM NEW."evidenceId"
           OR parent_row."findingId" IS DISTINCT FROM NEW."findingId"
           OR parent_row."auditChecklistItemId" IS DISTINCT FROM NEW."auditChecklistItemId" THEN
            RAISE EXCEPTION 'COMMENT_REPLY_TARGET: a reply is on the same item as its thread'
                USING ERRCODE = 'P0001';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS comment_reply_shape ON "Comment";
CREATE TRIGGER comment_reply_shape
    BEFORE INSERT OR UPDATE ON "Comment"
    FOR EACH ROW EXECUTE FUNCTION comment_reply_shape();

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security: the canonical triple
-- ═══════════════════════════════════════════════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON "Comment" TO app_user;

ALTER TABLE "Comment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Comment" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "Comment";
CREATE POLICY tenant_isolation ON "Comment"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS tenant_isolation_insert ON "Comment";
CREATE POLICY tenant_isolation_insert ON "Comment"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS superuser_bypass ON "Comment";
CREATE POLICY superuser_bypass ON "Comment"
    USING (current_setting('role') != 'app_user');

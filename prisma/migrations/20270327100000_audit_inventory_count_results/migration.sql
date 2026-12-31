-- Infleqt Audit 7b-2: the results of a stock count, at the desk.
--
-- Additive: three tables, and an index on the counted numbers for a key to one of
-- them. The build before it runs unchanged on it.

-- CreateTable
CREATE TABLE "AuditInventoryDecision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "countId" TEXT,
    "countLineId" TEXT,
    "ordinal" INTEGER NOT NULL,
    "about" DECIMAL(30,6) NOT NULL,
    "explained" DECIMAL(30,6) NOT NULL,
    "decisionCode" TEXT NOT NULL,
    "inventoryDecisionNote" TEXT NOT NULL,
    "commandKey" VARCHAR(64) NOT NULL,
    "decidedByUserId" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventorySignOff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "countId" TEXT,
    "ordinal" INTEGER NOT NULL,
    "step" TEXT NOT NULL,
    "inventoryConclusion" TEXT,
    "concludedByUserId" TEXT NOT NULL,
    "reviewedByUserId" TEXT,
    "standsOn" VARCHAR(64) NOT NULL,
    "rulesVersion" INTEGER NOT NULL,
    "figures" JSONB,
    "commandKey" VARCHAR(64) NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventorySignOff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryEvidence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "countId" TEXT,
    "entryId" TEXT,
    "evidenceId" TEXT NOT NULL,
    "attachedByUserId" TEXT NOT NULL,
    "attachedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "takenOffAt" TIMESTAMP(3),
    "takenOffByUserId" TEXT,

    CONSTRAINT "AuditInventoryEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditInventoryDecision_tenantId_countId_idx" ON "AuditInventoryDecision"("tenantId", "countId");

-- CreateIndex
CREATE INDEX "AuditInventoryDecision_tenantId_auditId_idx" ON "AuditInventoryDecision"("tenantId", "auditId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryDecision_tenantId_countLineId_source_ordinal_key" ON "AuditInventoryDecision"("tenantId", "countLineId", "source", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryDecision_tenantId_commandKey_key" ON "AuditInventoryDecision"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventorySignOff_tenantId_auditId_idx" ON "AuditInventorySignOff"("tenantId", "auditId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventorySignOff_tenantId_countId_ordinal_key" ON "AuditInventorySignOff"("tenantId", "countId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventorySignOff_tenantId_commandKey_key" ON "AuditInventorySignOff"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventoryEvidence_tenantId_evidenceId_idx" ON "AuditInventoryEvidence"("tenantId", "evidenceId");

-- CreateIndex
CREATE INDEX "AuditInventoryEvidence_tenantId_entryId_idx" ON "AuditInventoryEvidence"("tenantId", "entryId");

-- CreateIndex
CREATE INDEX "AuditInventoryEvidence_tenantId_auditId_idx" ON "AuditInventoryEvidence"("tenantId", "auditId");

-- CreateIndex
CREATE INDEX "AuditInventoryEvidence_tenantId_countId_idx" ON "AuditInventoryEvidence"("tenantId", "countId");

-- The same evidence once for the count as a whole, and once for each number of it;
-- again after it was taken off. Prisma cannot say "WHERE", so it is only here.
CREATE UNIQUE INDEX "AuditInventoryEvidence_attached_once" ON "AuditInventoryEvidence"("tenantId", "countId", "entryId", "evidenceId") NULLS NOT DISTINCT WHERE "takenOffAt" IS NULL;

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountEntry_tenantId_countId_id_key" ON "AuditInventoryCountEntry"("tenantId", "countId", "id");

-- AddForeignKey
ALTER TABLE "AuditInventoryDecision" ADD CONSTRAINT "AuditInventoryDecision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryDecision" ADD CONSTRAINT "AuditInventoryDecision_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryDecision" ADD CONSTRAINT "AuditInventoryDecision_tenantId_countId_countLineId_fkey" FOREIGN KEY ("tenantId", "countId", "countLineId") REFERENCES "AuditInventoryCountLine"("tenantId", "countId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventorySignOff" ADD CONSTRAINT "AuditInventorySignOff_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventorySignOff" ADD CONSTRAINT "AuditInventorySignOff_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventorySignOff" ADD CONSTRAINT "AuditInventorySignOff_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryEvidence" ADD CONSTRAINT "AuditInventoryEvidence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryEvidence" ADD CONSTRAINT "AuditInventoryEvidence_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryEvidence" ADD CONSTRAINT "AuditInventoryEvidence_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryEvidence" ADD CONSTRAINT "AuditInventoryEvidence_tenantId_countId_entryId_fkey" FOREIGN KEY ("tenantId", "countId", "entryId") REFERENCES "AuditInventoryCountEntry"("tenantId", "countId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryEvidence" ADD CONSTRAINT "AuditInventoryEvidence_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What a row may hold ───────────────────────────────────────────────────
-- The last line, not the first: the usecase asks each of these before it writes.
-- A further source is added with a CHECK of its own beside these.

ALTER TABLE "AuditInventoryDecision"
    ADD CONSTRAINT "AuditInventoryDecision_source_known" CHECK ("source" IN ('COUNT_LINE')),
    ADD CONSTRAINT "AuditInventoryDecision_count_line_shape" CHECK ("source" <> 'COUNT_LINE' OR ("countId" IS NOT NULL AND "countLineId" IS NOT NULL)),
    ADD CONSTRAINT "AuditInventoryDecision_code_known" CHECK ("decisionCode" IN ('ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER')),
    -- An error explains nothing, and nothing else does; no more is explained than there is, in its own direction.
    ADD CONSTRAINT "AuditInventoryDecision_explained_shape" CHECK (
        "about" <> 0 AND ("decisionCode" = 'ERROR') = ("explained" = 0)
        AND "explained" * "about" >= 0 AND abs("explained") <= abs("about")),
    ADD CONSTRAINT "AuditInventoryDecision_order" CHECK ("ordinal" >= 1);

ALTER TABLE "AuditInventorySignOff"
    ADD CONSTRAINT "AuditInventorySignOff_source_known" CHECK ("source" IN ('COUNT')),
    ADD CONSTRAINT "AuditInventorySignOff_count_shape" CHECK ("source" <> 'COUNT' OR ("countId" IS NOT NULL AND ("step" = 'CONCLUDED') = ("figures" IS NOT NULL))),
    ADD CONSTRAINT "AuditInventorySignOff_step_shape" CHECK (
        ("step" = 'CONCLUDED' AND "inventoryConclusion" IS NOT NULL AND "reviewedByUserId" IS NULL)
        OR ("step" = 'REVIEWED' AND "inventoryConclusion" IS NULL AND "reviewedByUserId" IS NOT NULL AND "reviewedByUserId" <> "concludedByUserId")),
    ADD CONSTRAINT "AuditInventorySignOff_order" CHECK ("ordinal" >= 1 AND "rulesVersion" >= 1);

ALTER TABLE "AuditInventoryEvidence"
    ADD CONSTRAINT "AuditInventoryEvidence_of_something" CHECK ("countId" IS NOT NULL),
    ADD CONSTRAINT "AuditInventoryEvidence_taken_off_by_somebody" CHECK (("takenOffAt" IS NULL) = ("takenOffByUserId" IS NULL));

-- ─── Added to ──────────────────────────────────────────────────────────────

CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryDecision"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('inventoryDecisionNote');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventorySignOff"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('inventoryConclusion');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryEvidence"
    FOR EACH ROW WHEN (NOT (OLD."takenOffAt" IS NULL AND NEW."takenOffAt" IS NOT NULL))
    EXECUTE FUNCTION audit_inventory_added_only();

-- Taken off once, and nothing else of it is another then. The record stays: a
-- confirmation that was there when somebody reviewed must not go without a trace.
CREATE FUNCTION audit_inventory_taken_off() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF to_jsonb(OLD) - 'takenOffAt' - 'takenOffByUserId' IS DISTINCT FROM to_jsonb(NEW) - 'takenOffAt' - 'takenOffByUserId' THEN
        RAISE EXCEPTION 'AUDIT_INVENTORY_ADDED_ONLY: % % is only ever taken off', TG_TABLE_NAME, OLD."id";
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER audit_inventory_taken_off BEFORE UPDATE ON "AuditInventoryEvidence"
    FOR EACH ROW WHEN (OLD."takenOffAt" IS NULL AND NEW."takenOffAt" IS NOT NULL)
    EXECUTE FUNCTION audit_inventory_taken_off();

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditInventoryDecision', 'AuditInventorySignOff', 'AuditInventoryEvidence'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        -- The default privileges grant everything, so it is taken back by name.
        EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END LOOP;
END $$;
-- To take an attachment off.
GRANT UPDATE ("takenOffAt", "takenOffByUserId") ON "AuditInventoryEvidence" TO app_user;

-- ─── A large file for it ──────────────────────────────────────────────────
-- One more thing a file sent in pieces may be for; it names the count, which
-- "StoredUpload_target_named" already asks. The whole list is written again: the
-- migration that writes this CHECK last decides it. Widening only.
ALTER TABLE "StoredUpload" DROP CONSTRAINT "StoredUpload_purpose_known";
ALTER TABLE "StoredUpload" ADD CONSTRAINT "StoredUpload_purpose_known"
    CHECK ("uploadPurpose" IN ('EVIDENCE_FILE', 'EVIDENCE_ARCHIVE', 'EVIDENCE_REPLACEMENT', 'CONTROL_EVIDENCE',
        'NIS2_EXTERNAL_FILE', 'NIS2_EXTERNAL_ARCHIVE', 'CLIENT_REQUEST_FILE', 'REQUEST_TEMPLATE_FILE', 'INVENTORY_COUNT_EVIDENCE'));

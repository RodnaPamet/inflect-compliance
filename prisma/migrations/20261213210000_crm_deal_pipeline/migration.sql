-- Inflect Business P04.1: the CRM deal pipeline.
--
-- A pipeline is a sequence of stages: open stages in the order a manager sets,
-- then one WON and one LOST outcome. A deal sits in one stage of its own
-- pipeline (the foreign key names both, so a deal can never point at another
-- pipeline's stage). Every move is one command, named by the caller, recorded
-- as one append-only stage change in the transaction that moves the deal; the
-- command id is unique per workspace, so a repeated command is the same change.
-- A deal's value is an integer count of its currency's minor units.
--
-- Additive only: four new tables, three enums and three timeline kinds.
-- Nothing reads them unless a workspace holds CRM, and no workspace in
-- production does.

-- CreateEnum
CREATE TYPE "CrmStageKind" AS ENUM ('OPEN', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "CrmDealLostReason" AS ENUM ('PRICE', 'COMPETITOR', 'NO_BUDGET', 'NO_DECISION', 'TIMING', 'OTHER');

-- CreateEnum
CREATE TYPE "CrmStageChangeKind" AS ENUM ('CREATED', 'MOVED', 'TRANSFERRED', 'CORRECTED', 'MIGRATED');

-- AlterEnum
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'DEAL_CREATED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'DEAL_MOVED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ACCOUNT_BECAME_CUSTOMER';

-- CreateTable
CREATE TABLE "CrmPipeline" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmStage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CrmStageKind" NOT NULL,
    "position" INTEGER,
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDeal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "expectedCloseDate" DATE,
    "ownerUserId" TEXT,
    "lostReason" "CrmDealLostReason",
    "closedAt" TIMESTAMP(3),
    "stageEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createKey" TEXT,
    "createFingerprint" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDeal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmStageChange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "kind" "CrmStageChangeKind" NOT NULL,
    "commandId" TEXT NOT NULL,
    "fromStageId" TEXT,
    "toStageId" TEXT NOT NULL,
    "fromPipelineId" TEXT,
    "toPipelineId" TEXT NOT NULL,
    "fromVersion" INTEGER,
    "toVersion" INTEGER NOT NULL,
    "lostReason" "CrmDealLostReason",
    "moveNote" TEXT,
    "correctsChangeId" TEXT,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmStageChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmPipeline_tenantId_createdAt_idx" ON "CrmPipeline"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmPipeline_tenantId_id_key" ON "CrmPipeline"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmStage_tenantId_pipelineId_position_idx" ON "CrmStage"("tenantId", "pipelineId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStage_tenantId_id_key" ON "CrmStage"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStage_tenantId_pipelineId_id_key" ON "CrmStage"("tenantId", "pipelineId", "id");

-- CreateIndex
CREATE INDEX "CrmDeal_tenantId_pipelineId_stageId_updatedAt_idx" ON "CrmDeal"("tenantId", "pipelineId", "stageId", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmDeal_tenantId_pipelineId_createdAt_idx" ON "CrmDeal"("tenantId", "pipelineId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmDeal_tenantId_accountId_idx" ON "CrmDeal"("tenantId", "accountId");

-- CreateIndex
CREATE INDEX "CrmDeal_tenantId_ownerUserId_idx" ON "CrmDeal"("tenantId", "ownerUserId");

-- CreateIndex
CREATE INDEX "CrmDeal_tenantId_expectedCloseDate_idx" ON "CrmDeal"("tenantId", "expectedCloseDate");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeal_tenantId_id_key" ON "CrmDeal"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeal_tenantId_createKey_key" ON "CrmDeal"("tenantId", "createKey");

-- CreateIndex
CREATE INDEX "CrmStageChange_tenantId_dealId_createdAt_idx" ON "CrmStageChange"("tenantId", "dealId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmStageChange_tenantId_fromStageId_idx" ON "CrmStageChange"("tenantId", "fromStageId");

-- CreateIndex
CREATE INDEX "CrmStageChange_tenantId_toStageId_idx" ON "CrmStageChange"("tenantId", "toStageId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStageChange_tenantId_id_key" ON "CrmStageChange"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStageChange_tenantId_commandId_key" ON "CrmStageChange"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmPipeline" ADD CONSTRAINT "CrmPipeline_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStage" ADD CONSTRAINT "CrmStage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStage" ADD CONSTRAINT "CrmStage_tenantId_pipelineId_fkey" FOREIGN KEY ("tenantId", "pipelineId") REFERENCES "CrmPipeline"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_tenantId_pipelineId_fkey" FOREIGN KEY ("tenantId", "pipelineId") REFERENCES "CrmPipeline"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_tenantId_pipelineId_stageId_fkey" FOREIGN KEY ("tenantId", "pipelineId", "stageId") REFERENCES "CrmStage"("tenantId", "pipelineId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStageChange" ADD CONSTRAINT "CrmStageChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStageChange" ADD CONSTRAINT "CrmStageChange_tenantId_dealId_fkey" FOREIGN KEY ("tenantId", "dealId") REFERENCES "CrmDeal"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStageChange" ADD CONSTRAINT "CrmStageChange_tenantId_fromStageId_fkey" FOREIGN KEY ("tenantId", "fromStageId") REFERENCES "CrmStage"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStageChange" ADD CONSTRAINT "CrmStageChange_tenantId_toStageId_fkey" FOREIGN KEY ("tenantId", "toStageId") REFERENCES "CrmStage"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "CrmPipeline" ADD CONSTRAINT "CrmPipeline_shape"
    CHECK (length(btrim("name")) BETWEEN 1 AND 120 AND "version" >= 1);

-- One default pipeline per workspace.
CREATE UNIQUE INDEX "CrmPipeline_one_default_per_tenant"
    ON "CrmPipeline"("tenantId") WHERE "isDefault";

CREATE OR REPLACE FUNCTION crm_pipeline_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    IF OLD."isDefault" AND NOT NEW."isDefault" THEN
        RAISE EXCEPTION 'CRM_PIPELINE_DEFAULT_FIXED: the default pipeline stays the default';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_pipeline_guard ON "CrmPipeline";
CREATE TRIGGER crm_pipeline_guard
    BEFORE UPDATE ON "CrmPipeline"
    FOR EACH ROW EXECUTE FUNCTION crm_pipeline_guard();

-- An open stage has a position and may be retired; WON and LOST have none and
-- never are. A pipeline has at most one WON and one LOST stage.
ALTER TABLE "CrmStage" ADD CONSTRAINT "CrmStage_shape"
    CHECK (
        length(btrim("name")) BETWEEN 1 AND 80
        AND (("kind" = 'OPEN') = ("position" IS NOT NULL))
        AND ("position" IS NULL OR "position" >= 1)
        AND ("kind" = 'OPEN' OR "retiredAt" IS NULL)
    );
CREATE UNIQUE INDEX "CrmStage_one_outcome_of_each_kind"
    ON "CrmStage"("tenantId", "pipelineId", "kind") WHERE "kind" <> 'OPEN';

-- A stage keeps its workspace, its pipeline and its kind, and a retirement is
-- final.
CREATE OR REPLACE FUNCTION crm_stage_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    IF NEW."pipelineId" IS DISTINCT FROM OLD."pipelineId" OR NEW."kind" IS DISTINCT FROM OLD."kind" THEN
        RAISE EXCEPTION 'CRM_STAGE_FIXED: a stage keeps its pipeline and its kind';
    END IF;
    IF OLD."retiredAt" IS NOT NULL AND NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt" THEN
        RAISE EXCEPTION 'CRM_STAGE_RETIRED: a retired stage stays retired';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stage_guard ON "CrmStage";
CREATE TRIGGER crm_stage_guard
    BEFORE UPDATE ON "CrmStage"
    FOR EACH ROW EXECUTE FUNCTION crm_stage_guard();

ALTER TABLE "CrmDeal" ADD CONSTRAINT "CrmDeal_shape"
    CHECK (
        length(btrim("title")) BETWEEN 1 AND 300
        AND "amountMinor" BETWEEN 0 AND 2000000000
        AND "currency" ~ '^[A-Z]{3}$'
        AND ("createKey" IS NULL OR length("createKey") BETWEEN 8 AND 200)
        AND (("createKey" IS NULL) = ("createFingerprint" IS NULL))
        AND ("createFingerprint" IS NULL OR "createFingerprint" ~ '^[0-9a-f]{64}$')
        AND "version" >= 1
    );

-- A deal keeps its workspace, its account and the command that opened it. It
-- enters only a live stage. A lost reason is set exactly while the deal is in
-- its pipeline's LOST stage, and a close time exactly while it is WON or LOST.
CREATE OR REPLACE FUNCTION crm_deal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    stage_kind "CrmStageKind";
    stage_retired timestamp(3);
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
            RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
        END IF;
        IF NEW."accountId" IS DISTINCT FROM OLD."accountId"
           OR NEW."createKey" IS DISTINCT FROM OLD."createKey"
           OR NEW."createFingerprint" IS DISTINCT FROM OLD."createFingerprint"
           OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
            RAISE EXCEPTION 'CRM_DEAL_FIXED: a deal keeps its account and its opening command';
        END IF;
    END IF;
    SELECT "kind", "retiredAt" INTO stage_kind, stage_retired
      FROM "CrmStage"
     WHERE "tenantId" = NEW."tenantId" AND "pipelineId" = NEW."pipelineId" AND "id" = NEW."stageId";
    IF stage_kind IS NULL THEN
        RAISE EXCEPTION 'CRM_DEAL_STAGE_UNKNOWN: a deal sits in a stage of its own pipeline';
    END IF;
    IF stage_retired IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."stageId" IS DISTINCT FROM OLD."stageId") THEN
        RAISE EXCEPTION 'CRM_DEAL_STAGE_RETIRED: a deal never enters a retired stage';
    END IF;
    IF (stage_kind = 'LOST') <> (NEW."lostReason" IS NOT NULL) THEN
        RAISE EXCEPTION 'CRM_DEAL_LOST_REASON: a lost deal names why, and only a lost deal does';
    END IF;
    IF (stage_kind <> 'OPEN') <> (NEW."closedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'CRM_DEAL_CLOSED_AT: a won or lost deal says when, and only it does';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_deal_guard ON "CrmDeal";
CREATE TRIGGER crm_deal_guard
    BEFORE INSERT OR UPDATE ON "CrmDeal"
    FOR EACH ROW EXECUTE FUNCTION crm_deal_guard();

-- A creation has no before; every other change names the version it moved
-- from, and the deal's version moves by one. A correction names what it
-- undoes and why; a move within a pipeline stays in it, and a transfer leaves
-- it. `moveNote` is ciphertext (Epic B), so it is checked for presence only.
ALTER TABLE "CrmStageChange" ADD CONSTRAINT "CrmStageChange_shape"
    CHECK (
        length("commandId") BETWEEN 8 AND 200
        AND (("kind" = 'CREATED') = ("fromStageId" IS NULL))
        AND (("fromStageId" IS NULL) = ("fromPipelineId" IS NULL))
        AND (("fromStageId" IS NULL) = ("fromVersion" IS NULL))
        AND (("fromVersion" IS NULL AND "toVersion" = 1) OR "toVersion" = "fromVersion" + 1)
        AND (("kind" = 'CORRECTED') = ("correctsChangeId" IS NOT NULL))
        AND ("kind" <> 'CORRECTED' OR "moveNote" IS NOT NULL)
        AND ("kind" NOT IN ('MOVED', 'MIGRATED') OR "fromPipelineId" = "toPipelineId")
        AND ("kind" <> 'TRANSFERRED' OR "fromPipelineId" <> "toPipelineId")
    );

-- One opening change per deal.
CREATE UNIQUE INDEX "CrmStageChange_one_creation_per_deal"
    ON "CrmStageChange"("tenantId", "dealId") WHERE "kind" = 'CREATED';

-- The history is append only. The one admitted update is a key-rotation sweep
-- re-wrapping a note's ciphertext (ciphertext in, `v2:` ciphertext out, every
-- other column unchanged).
CREATE OR REPLACE FUNCTION crm_stage_change_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'moveNote') IS DISTINCT FROM (to_jsonb(OLD) - 'moveNote') THEN
        RAISE EXCEPTION 'CRM_STAGE_CHANGE_APPEND_ONLY: a stage change is never changed';
    END IF;
    IF NEW."moveNote" IS DISTINCT FROM OLD."moveNote" AND NOT (
           OLD."moveNote" ~ '^v[12]:' AND NEW."moveNote" ~ '^v2:') THEN
        RAISE EXCEPTION 'CRM_STAGE_CHANGE_APPEND_ONLY: a stage change is never changed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stage_change_append_only ON "CrmStageChange";
CREATE TRIGGER crm_stage_change_append_only
    BEFORE UPDATE ON "CrmStageChange"
    FOR EACH ROW EXECUTE FUNCTION crm_stage_change_append_only();

-- Pipelines, stages, deals and their history are never deleted by the
-- application: a stage is retired, a deal is lost. A tenant purge, run by the
-- owning role's referential actions, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmPipeline", "CrmStage", "CrmDeal", "CrmStageChange" TO app_user;
        REVOKE DELETE ON "CrmPipeline", "CrmStage", "CrmDeal", "CrmStageChange" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P03.1a's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmPipeline', 'CrmStage', 'CrmDeal', 'CrmStageChange']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;

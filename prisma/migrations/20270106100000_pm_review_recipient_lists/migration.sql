-- Islestone module A13e: a recipient list named as a reviewer (module map;
-- Islestone's `WorkItemReviewStepList` and `viaRecipientListId` of its
-- migration 20261208120600_reviews and `recipientListId` of its
-- 20261209120000_type_review_steps, same licensor; its owner decisions 154 and
-- 159), in the `pm` schema.
--
-- 1) Prisma's DDL: `WorkItemReviewStepList`, the lists an item's step names;
--    `WorkItemReviewer.viaRecipientListId`, the list a reviewer came from; and
--    on a type's default step a reviewer row that names a member or a
--    workspace list (`userId` becomes nullable).
-- 2) What Prisma cannot declare: a default reviewer names exactly one of the
--    two.
-- 3) The triggers: a step's lists change only before it opens, in a live
--    round; and the list a reviewer came from is part of the row's identity.
--    A cascade passes, and so does the purge of a deleted workspace
--    (`"pm"."purging_deleted_workspace"`), as for A13a's tables.
-- 4) The grants.
-- 5) Row-level security with the module-visibility policy.
--
-- `WorkItemReviewStepList.recipientListId` cascades, where Islestone's is
-- RESTRICT: a list is never deleted by a person, and goes only with its
-- project's purge. An item that moved to another project may still name the
-- list of the one it left, and RESTRICT would stop that purge for good.
--
-- Nothing the previous release writes is refused: every row it makes names a
-- member, and the new column of `WorkItemReviewer` is nullable. Each construct
-- has a catalogue test (tests/integration/pm-review-lists.test.ts).

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────

-- AlterTable
ALTER TABLE "pm"."WorkItemReviewer" ADD COLUMN     "viaRecipientListId" TEXT;

-- AlterTable
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD COLUMN     "recipientListId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "pm"."WorkItemReviewStepList" (
    "tenantId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "recipientListId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemReviewStepList_pkey" PRIMARY KEY ("stepId","recipientListId")
);

-- CreateIndex
CREATE INDEX "WorkItemReviewStepList_tenantId_stepId_idx" ON "pm"."WorkItemReviewStepList"("tenantId", "stepId");

-- CreateIndex
CREATE INDEX "WorkItemReviewStepList_tenantId_recipientListId_idx" ON "pm"."WorkItemReviewStepList"("tenantId", "recipientListId");

-- CreateIndex
CREATE INDEX "WorkItemTypeReviewStepReviewer_tenantId_recipientListId_idx" ON "pm"."WorkItemTypeReviewStepReviewer"("tenantId", "recipientListId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTypeReviewStepReviewer_stepId_recipientListId_key" ON "pm"."WorkItemTypeReviewStepReviewer"("stepId", "recipientListId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewStepList" ADD CONSTRAINT "WorkItemReviewStepList_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewStepList" ADD CONSTRAINT "WorkItemReviewStepList_stepId_tenantId_fkey" FOREIGN KEY ("stepId", "tenantId") REFERENCES "pm"."WorkItemReviewStep"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewStepList" ADD CONSTRAINT "WorkItemReviewStepList_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD CONSTRAINT "WorkItemTypeReviewStepReviewer_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A default reviewer names a member or a list, never both and never neither.
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD CONSTRAINT "WorkItemTypeReviewStepReviewer_one_target"
    CHECK (("userId" IS NULL) <> ("recipientListId" IS NULL));

-- ─── 3) The record is never rewritten ─────────────────────────────

-- A step's lists: changed only while the step is PENDING in a live round.
CREATE OR REPLACE FUNCTION "pm"."work_item_review_step_list_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    step_status "pm"."ReviewStepStatus";
    round_status "pm"."ReviewRoundStatus";
    the_step TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        the_step := OLD."stepId";
    ELSE
        the_step := NEW."stepId";
    END IF;
    SELECT s."status", r."status" INTO step_status, round_status
      FROM "pm"."WorkItemReviewStep" s JOIN "pm"."WorkItemReviewRound" r ON r."id" = s."roundId"
     WHERE s."id" = the_step;
    IF step_status <> 'PENDING' OR round_status IN ('COMPLETED', 'RETURNED', 'WITHDRAWN')
       OR (TG_OP = 'UPDATE' AND OLD."stepId" <> NEW."stepId") THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: a step''s lists change only before it opens' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_review_step_list_frozen
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."WorkItemReviewStepList"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_review_step_list_frozen"();

-- A13a's reviewer trigger, with the list a person came from: unchanged in the
-- key rotations' re-wrap, and part of a row's identity. Nothing else in it
-- moves.
CREATE OR REPLACE FUNCTION "pm"."work_item_reviewer_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    step_status "pm"."ReviewStepStatus";
    round_status "pm"."ReviewRoundStatus";
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'REVIEWER_NEVER_DELETED: a reviewer is withdrawn, never removed' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW."responseText" IS DISTINCT FROM OLD."responseText"
       AND OLD."responseText" ~ '^v[0-9]+:' AND NEW."responseText" ~ '^v[0-9]+:'
       AND (NEW."id", NEW."tenantId", NEW."stepId", NEW."roundId", NEW."workItemId", NEW."userId", NEW."viaRecipientListId",
            NEW."outcome", NEW."respondedAt", NEW."itemVersionAt", NEW."withdrawnAt", NEW."withdrawnReason", NEW."addedById", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."stepId", OLD."roundId", OLD."workItemId", OLD."userId", OLD."viaRecipientListId",
            OLD."outcome", OLD."respondedAt", OLD."itemVersionAt", OLD."withdrawnAt", OLD."withdrawnReason", OLD."addedById", OLD."createdAt") THEN
        -- The key rotations' re-wrap: one ciphertext for another.
        RETURN NEW;
    END IF;
    SELECT s."status", r."status" INTO step_status, round_status
      FROM "pm"."WorkItemReviewStep" s JOIN "pm"."WorkItemReviewRound" r ON r."id" = s."roundId"
     WHERE s."id" = NEW."stepId";
    IF round_status IN ('COMPLETED', 'RETURNED', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'REVIEW_ROUND_ENDED: an ended review round is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    IF step_status NOT IN ('PENDING', 'OPEN') THEN
        RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a completed review step and its responses are never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."outcome" IS NOT NULL OR NEW."withdrawnAt" IS NOT NULL THEN
            RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a reviewer is added with no response' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."withdrawnAt" IS NOT NULL THEN
        RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a withdrawn reviewer stays withdrawn' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."stepId" <> OLD."stepId"
       OR NEW."roundId" <> OLD."roundId" OR NEW."workItemId" <> OLD."workItemId" OR NEW."userId" <> OLD."userId"
       OR NEW."viaRecipientListId" IS DISTINCT FROM OLD."viaRecipientListId"
       OR NEW."addedById" <> OLD."addedById" OR NEW."createdAt" <> OLD."createdAt" THEN
        RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a reviewer row''s identity never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."outcome" IS NOT NULL AND NEW."outcome" IS NULL THEN
        RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a response is changed, never taken back' USING ERRCODE = 'check_violation';
    END IF;
    IF step_status <> 'OPEN' AND NEW."outcome" IS DISTINCT FROM OLD."outcome" THEN
        RAISE EXCEPTION 'REVIEW_RESPONSE_FROZEN: a review step is responded to only while it is open' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── 4) Grants ────────────────────────────────────────────────────
-- A step not yet opened is replaced by an edit, and its lists with it, so
-- `app_user` holds DELETE, held by the trigger above.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemReviewStepList" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemReviewStepList']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;

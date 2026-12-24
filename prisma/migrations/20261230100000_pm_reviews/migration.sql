-- Islestone module A13a: the PM module's review rounds, steps and reviewers
-- (module map; Islestone's migration 20261208120600_reviews, same licensor;
-- its ADR 0009 and owner decisions 148 to 165), in the `pm` schema.
--
-- 1) Prisma's DDL: four enums and three tenant tables.
-- 2) What Prisma cannot declare: one live round per item, one open step per
--    round, the CHECKs on the text and response columns.
-- 3) The triggers that keep a review's record from being rewritten:
--      - an ended round (COMPLETED, RETURNED, WITHDRAWN) is never changed, and
--        neither is any of its steps or reviewer rows;
--      - an ended step (COMPLETED, RETURNED, SKIPPED, WITHDRAWN) and its
--        reviewers' responses are frozen (decision 162: a response may
--        change only while its step is open);
--      - a step's name, mode, days and position change only while PENDING;
--      - a reviewer row is withdrawn, never deleted, and never un-withdrawn;
--        a response is never taken back.
--    The one admitted change to a frozen row is the key rotations' re-wrap of
--    `WorkItemReviewer.responseText` (one ciphertext for another, every other
--    column unchanged). A cascade from the item's purge or the workspace's
--    delete passes (`pg_trigger_depth() > 1`: the referential action is
--    itself a trigger).
-- 4) The grants. `app_user` holds no DELETE on rounds or reviewer rows: the
--    record keeps who was asked.
-- 5) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-review-record.test.ts).
--
-- Left out: Islestone's `WorkItemReviewStepList` and `viaRecipientListId` (a
-- step that names recipient lists), which come with the lists (A12g), and the
-- index of its time waiting (its 3.6b), which comes with analytics. The four
-- bell types are in the enum since F6b.

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "pm"."ReviewRoundStatus" AS ENUM ('PLANNED', 'OPEN', 'COMPLETED', 'RETURNED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "pm"."ReviewStepMode" AS ENUM ('ALL', 'ANY');

-- CreateEnum
CREATE TYPE "pm"."ReviewStepStatus" AS ENUM ('PENDING', 'OPEN', 'COMPLETED', 'RETURNED', 'SKIPPED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "pm"."ReviewOutcome" AS ENUM ('SIGNED_OFF', 'RETURNED');


-- CreateTable
CREATE TABLE "pm"."WorkItemReviewRound" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" "pm"."ReviewRoundStatus" NOT NULL DEFAULT 'PLANNED',
    "startedByUserId" TEXT,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endedByUserId" TEXT,
    "endReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemReviewRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkItemReviewStep" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "pm"."ReviewStepMode" NOT NULL DEFAULT 'ALL',
    "dueInWorkingDays" INTEGER NOT NULL,
    "status" "pm"."ReviewStepStatus" NOT NULL DEFAULT 'PENDING',
    "openedAt" TIMESTAMP(3),
    "dueOn" DATE,
    "endedAt" TIMESTAMP(3),
    "skippedByUserId" TEXT,
    "skipReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemReviewStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkItemReviewer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "outcome" "pm"."ReviewOutcome",
    "respondedAt" TIMESTAMP(3),
    "responseText" TEXT,
    "itemVersionAt" INTEGER,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkItemReviewRound_tenantId_status_idx" ON "pm"."WorkItemReviewRound"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewRound_id_tenantId_key" ON "pm"."WorkItemReviewRound"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewRound_id_workItemId_tenantId_key" ON "pm"."WorkItemReviewRound"("id", "workItemId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewRound_tenantId_workItemId_number_key" ON "pm"."WorkItemReviewRound"("tenantId", "workItemId", "number");

-- CreateIndex
CREATE INDEX "WorkItemReviewStep_tenantId_roundId_workItemId_idx" ON "pm"."WorkItemReviewStep"("tenantId", "roundId", "workItemId");

-- CreateIndex
CREATE INDEX "WorkItemReviewStep_tenantId_status_dueOn_idx" ON "pm"."WorkItemReviewStep"("tenantId", "status", "dueOn");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewStep_id_tenantId_key" ON "pm"."WorkItemReviewStep"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewStep_id_roundId_workItemId_tenantId_key" ON "pm"."WorkItemReviewStep"("id", "roundId", "workItemId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewStep_roundId_position_key" ON "pm"."WorkItemReviewStep"("roundId", "position");

-- CreateIndex
CREATE INDEX "WorkItemReviewer_tenantId_stepId_roundId_workItemId_idx" ON "pm"."WorkItemReviewer"("tenantId", "stepId", "roundId", "workItemId");

-- CreateIndex
CREATE INDEX "WorkItemReviewer_tenantId_userId_withdrawnAt_idx" ON "pm"."WorkItemReviewer"("tenantId", "userId", "withdrawnAt");

-- CreateIndex
CREATE INDEX "WorkItemReviewer_tenantId_workItemId_idx" ON "pm"."WorkItemReviewer"("tenantId", "workItemId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemReviewer_stepId_userId_key" ON "pm"."WorkItemReviewer"("stepId", "userId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_roundId_workItemId_tenantId_fkey" FOREIGN KEY ("roundId", "workItemId", "tenantId") REFERENCES "pm"."WorkItemReviewRound"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_stepId_roundId_workItemId_tenantId_fkey" FOREIGN KEY ("stepId", "roundId", "workItemId", "tenantId") REFERENCES "pm"."WorkItemReviewStep"("id", "roundId", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- At most one PLANNED or OPEN round per item (ADR 0009 §1).
CREATE UNIQUE INDEX "WorkItemReviewRound_one_live_per_item"
    ON "pm"."WorkItemReviewRound" ("tenantId", "workItemId") WHERE "status" IN ('PLANNED', 'OPEN');

-- At most one OPEN step per round: steps run in order.
CREATE UNIQUE INDEX "WorkItemReviewStep_one_open_per_round"
    ON "pm"."WorkItemReviewStep" ("roundId") WHERE "status" = 'OPEN';

ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_number_positive" CHECK ("number" >= 1);
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_started"
    CHECK ("status" = 'PLANNED' OR ("startedAt" IS NOT NULL AND "startedByUserId" IS NOT NULL));
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_ended"
    CHECK (("status" IN ('PLANNED', 'OPEN')) = ("endedAt" IS NULL AND "endReason" IS NULL));
ALTER TABLE "pm"."WorkItemReviewRound" ADD CONSTRAINT "WorkItemReviewRound_end_reason"
    CHECK ("endReason" IS NULL OR "endReason" IN ('COMPLETED', 'RETURNED', 'ITEM_CLOSED', 'ITEM_DELETED', 'WITHDRAWN_BY_PERSON'));

ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 120);
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_due_in_working_days"
    CHECK ("dueInWorkingDays" BETWEEN 1 AND 60);
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_position_positive" CHECK ("position" >= 1);
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_opened"
    CHECK (("openedAt" IS NULL) = ("dueOn" IS NULL) AND ("status" <> 'OPEN' OR "openedAt" IS NOT NULL));
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_ended"
    CHECK (("status" IN ('PENDING', 'OPEN')) = ("endedAt" IS NULL));
ALTER TABLE "pm"."WorkItemReviewStep" ADD CONSTRAINT "WorkItemReviewStep_skip"
    CHECK ((("status" = 'SKIPPED') = ("skipReason" IS NOT NULL))
       AND ("skipReason" IS NULL OR "skipReason" IN ('PERSON_SKIPPED', 'NO_REVIEWERS_LEFT')));

-- A response has its time and the item's version; a Return has its text
-- (decision 157); a withdrawn row has its reason and no response.
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_response"
    CHECK (("outcome" IS NULL) = ("respondedAt" IS NULL) AND ("outcome" IS NULL) = ("itemVersionAt" IS NULL));
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_return_has_text"
    CHECK ("outcome" IS DISTINCT FROM 'RETURNED' OR ("responseText" IS NOT NULL AND "responseText" <> ''));
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_text_with_response"
    CHECK ("responseText" IS NULL OR "outcome" IS NOT NULL);
ALTER TABLE "pm"."WorkItemReviewer" ADD CONSTRAINT "WorkItemReviewer_withdrawn"
    CHECK ((("withdrawnAt" IS NULL) = ("withdrawnReason" IS NULL))
       AND NOT ("withdrawnAt" IS NOT NULL AND "outcome" IS NOT NULL)
       AND ("withdrawnReason" IS NULL OR "withdrawnReason" IN ('MEMBER_REMOVED', 'STEP_ENDED', 'REMOVED_BY_PERSON', 'BECAME_ASSIGNEE', 'NOT_ELIGIBLE')));

-- ─── 3) The record is never rewritten ─────────────────────────────

-- Whether a direct DELETE belongs to the purge of a deleted workspace:
-- `tenant-purge.ts` deletes table by table, children first, so the trigger
-- depth that marks a cascade does not mark it. Never so for `app_user`, whose
-- workspace is live and whose deletes stay refused.
CREATE OR REPLACE FUNCTION "pm"."purging_deleted_workspace"(p_tenant TEXT) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT current_setting('role') <> 'app_user'
       AND EXISTS (SELECT 1 FROM "public"."Tenant" t WHERE t."id" = p_tenant AND t."deletedAt" IS NOT NULL)
$$;

-- A round: once ended, nothing changes; its identity never changes; it never
-- moves back to PLANNED; a direct delete of an ended round is refused (the
-- purge's cascade passes).
CREATE OR REPLACE FUNCTION "pm"."work_item_review_round_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() = 1 AND OLD."status" IN ('COMPLETED', 'RETURNED', 'WITHDRAWN')
           AND NOT "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RAISE EXCEPTION 'REVIEW_ROUND_ENDED: an ended review round is never rewritten' USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    IF OLD."status" IN ('COMPLETED', 'RETURNED', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'REVIEW_ROUND_ENDED: an ended review round is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."workItemId" <> OLD."workItemId"
       OR NEW."number" <> OLD."number" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
        RAISE EXCEPTION 'REVIEW_ROUND_IDENTITY: a review round''s identity never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'OPEN' AND NEW."status" = 'PLANNED' THEN
        RAISE EXCEPTION 'REVIEW_ROUND_REWOUND: an open review round never returns to planned' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_review_round_frozen
    BEFORE UPDATE OR DELETE ON "pm"."WorkItemReviewRound"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_review_round_frozen"();

-- A step: inserted only PENDING into a live round; edited only while
-- PENDING; frozen once ended or once its round ended; deleted directly only
-- while PENDING in a live round.
CREATE OR REPLACE FUNCTION "pm"."work_item_review_step_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    round_status "pm"."ReviewRoundStatus";
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        SELECT "status" INTO round_status FROM "pm"."WorkItemReviewRound" WHERE "id" = OLD."roundId";
        IF OLD."status" <> 'PENDING' OR round_status IN ('COMPLETED', 'RETURNED', 'WITHDRAWN') THEN
            RAISE EXCEPTION 'REVIEW_STEP_FROZEN: only a step not yet opened, in a live round, is removed' USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    SELECT "status" INTO round_status FROM "pm"."WorkItemReviewRound" WHERE "id" = NEW."roundId";
    IF round_status IN ('COMPLETED', 'RETURNED', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'REVIEW_ROUND_ENDED: an ended review round is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING' THEN
            RAISE EXCEPTION 'REVIEW_STEP_FROZEN: a step starts PENDING' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" NOT IN ('PENDING', 'OPEN') THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: an ended review step is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."roundId" <> OLD."roundId"
       OR NEW."workItemId" <> OLD."workItemId" OR NEW."createdAt" <> OLD."createdAt" THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: a review step''s identity never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" <> 'PENDING' AND (NEW."name" <> OLD."name" OR NEW."mode" <> OLD."mode"
       OR NEW."dueInWorkingDays" <> OLD."dueInWorkingDays" OR NEW."position" <> OLD."position") THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: an opened review step is not edited' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'OPEN' AND NEW."status" = 'PENDING' THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: an open review step never returns to pending' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."openedAt" IS NOT NULL AND (NEW."openedAt" IS DISTINCT FROM OLD."openedAt" OR NEW."dueOn" IS DISTINCT FROM OLD."dueOn") THEN
        RAISE EXCEPTION 'REVIEW_STEP_FROZEN: an opened step keeps its due date' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_review_step_frozen
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."WorkItemReviewStep"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_review_step_frozen"();

-- A reviewer row: added only to a PENDING or OPEN step of a live round, with
-- no response; responds only while its step is OPEN; the response may change
-- while the step is OPEN (decision 162) and is never taken back; frozen once
-- the step or the round ended, or once withdrawn; never deleted directly. The
-- key rotations' re-wrap of `responseText` passes on any row.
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
       AND (NEW."id", NEW."tenantId", NEW."stepId", NEW."roundId", NEW."workItemId", NEW."userId",
            NEW."outcome", NEW."respondedAt", NEW."itemVersionAt", NEW."withdrawnAt", NEW."withdrawnReason", NEW."addedById", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."stepId", OLD."roundId", OLD."workItemId", OLD."userId",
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

CREATE TRIGGER work_item_reviewer_frozen
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."WorkItemReviewer"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_reviewer_frozen"();

-- ─── 4) Grants ────────────────────────────────────────────────────
-- Steps not yet opened are removed (and their named reviewers with them, by
-- cascade), so steps keep DELETE, held by the trigger above. The REVOKE is
-- explicit because the schema's default privileges may grant DELETE.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."WorkItemReviewRound", "pm"."WorkItemReviewer" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."WorkItemReviewRound", "pm"."WorkItemReviewer" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemReviewStep" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemReviewRound', 'WorkItemReviewStep', 'WorkItemReviewer']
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

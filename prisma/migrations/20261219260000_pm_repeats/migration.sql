-- Islestone module A7d: the PM module's repeats (module map; Islestone's
-- sub-phase 2.5d, same licensor; its owner decisions 67 to 70), in the `pm`
-- schema.
--
-- 1) Prisma's DDL for the two enums, WorkItemRecurrence and the item's
--    "recurrenceId" / "occurrenceOn", with the edit Prisma cannot express:
--    the item's rule link is ON DELETE SET NULL ("recurrenceId") (Postgres
--    15's column list), so stopping a repeat keeps its items and never nulls
--    their "tenantId".
-- 2) The CHECKs: interval 1..99, lead days 0..30, max occurrences 2..1000,
--    weekdays 0..6 on a weekly rule only, the end after the first date, a
--    hold with its reason, and an occurrence's date beside its rule.
-- 3) The occurrence unique: one item per (recurrenceId, occurrenceOn), the
--    backstop of the job's claim.
-- 4) The grants, 5) row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-repeats.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."RecurrenceFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "pm"."RecurrenceHold" AS ENUM ('OWNER_NOT_ACTIVE', 'OWNER_NOT_PERMITTED', 'SOURCE_DELETED', 'PROJECT_ARCHIVED', 'ENDED', 'HELD_BY_MEMBER');

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "occurrenceOn" DATE,
ADD COLUMN     "recurrenceId" TEXT;

-- CreateTable
CREATE TABLE "pm"."WorkItemRecurrence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sourceWorkItemId" TEXT NOT NULL,
    "frequency" "pm"."RecurrenceFrequency" NOT NULL,
    "interval" INTEGER NOT NULL DEFAULT 1,
    "weekdays" INTEGER[],
    "firstOn" DATE NOT NULL,
    "endsOn" DATE,
    "maxOccurrences" INTEGER,
    "leadDays" INTEGER NOT NULL DEFAULT 3,
    "nextOccurrenceOn" DATE,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 0,
    "ownerUserId" TEXT NOT NULL,
    "heldAt" TIMESTAMP(3),
    "heldReason" "pm"."RecurrenceHold",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkItemRecurrence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkItemRecurrence_tenantId_nextOccurrenceOn_idx" ON "pm"."WorkItemRecurrence"("tenantId", "nextOccurrenceOn");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemRecurrence_id_tenantId_key" ON "pm"."WorkItemRecurrence"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemRecurrence_sourceWorkItemId_tenantId_key" ON "pm"."WorkItemRecurrence"("sourceWorkItemId", "tenantId");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_recurrenceId_idx" ON "pm"."WorkItem"("tenantId", "recurrenceId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_sourceWorkItemId_tenantId_fkey" FOREIGN KEY ("sourceWorkItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_recurrenceId_tenantId_fkey" FOREIGN KEY ("recurrenceId", "tenantId") REFERENCES "pm"."WorkItemRecurrence"("id", "tenantId") ON DELETE SET NULL ("recurrenceId") ON UPDATE NO ACTION;


-- ─── 2) CHECKs ────────────────────────────────────────────────────
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_interval_range"
    CHECK ("interval" >= 1 AND "interval" <= 99);
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_lead_days_range"
    CHECK ("leadDays" >= 0 AND "leadDays" <= 30);
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_max_occurrences_range"
    CHECK ("maxOccurrences" IS NULL OR ("maxOccurrences" >= 2 AND "maxOccurrences" <= 1000));
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_weekdays_valid"
    CHECK ("weekdays" <@ ARRAY[0,1,2,3,4,5,6] AND ("frequency" = 'WEEKLY' OR cardinality("weekdays") = 0));
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_ends_after_first"
    CHECK ("endsOn" IS NULL OR "endsOn" > "firstOn");
ALTER TABLE "pm"."WorkItemRecurrence" ADD CONSTRAINT "WorkItemRecurrence_held_has_reason"
    CHECK (("heldAt" IS NULL) = ("heldReason" IS NULL));
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_occurrence_has_date"
    CHECK ("recurrenceId" IS NULL OR "occurrenceOn" IS NOT NULL);

-- ─── 3) The occurrence unique ─────────────────────────────────────
CREATE UNIQUE INDEX "WorkItem_recurrence_occurrence_key"
    ON "pm"."WorkItem"("recurrenceId", "occurrenceOn") WHERE "recurrenceId" IS NOT NULL;

-- ─── 4) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemRecurrence" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemRecurrence']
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

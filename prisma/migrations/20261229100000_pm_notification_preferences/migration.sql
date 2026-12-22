-- Islestone module A12e: what each member hears about from the PM module
-- (module map; Islestone's migration 20261204120200_notification_preferences,
-- same licensor; its owner decision 132), in the `pm` schema.
--
-- 1) Prisma's DDL: `EmailDelivery` and `PmNotificationPreference`, one row per
--    member and type of notification. No row is the type's default. The
--    membership cascades, so a removed member's choices go.
-- 2) What Prisma cannot declare: only the module's own types, and IMMEDIATE
--    email only for the types that offer it (the client-safe list is
--    `src/lib/modules/pm/notification-preferences.ts`). The areas that add a
--    type with an immediate email widen the second CHECK with it.
-- 3) The grants. Going back to a default deletes the row.
-- 4) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test
-- (tests/integration/pm-notification-preferences.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."EmailDelivery" AS ENUM ('OFF', 'IMMEDIATE', 'DAILY');

-- CreateTable
CREATE TABLE "pm"."PmNotificationPreference" (
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "inApp" BOOLEAN NOT NULL,
    "emailDelivery" "pm"."EmailDelivery" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PmNotificationPreference_pkey" PRIMARY KEY ("tenantId","userId","type")
);

-- AddForeignKey
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
ALTER TABLE "pm"."PmNotificationPreference"
    ADD CONSTRAINT "PmNotificationPreference_module_types" CHECK (left("type"::text, 3) = 'PM_'),
    ADD CONSTRAINT "PmNotificationPreference_immediate_types"
        CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED'));

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."PmNotificationPreference" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['PmNotificationPreference']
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

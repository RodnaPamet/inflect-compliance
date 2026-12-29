-- The assistant's personal instructions, and what an owner allows it to do.
--
-- 1. Two switches on the workspace's settings: charts and files in answers (on,
--    as they are today) and personal instructions (off).
-- 2. `AssistantProfile`: what one person tells the assistant about themselves
--    in one workspace. Nobody else reads it, an owner included: a RESTRICTIVE
--    policy against `app.user_id`, as for `CrmPrivateNote`. A transaction that
--    names no person sees no row.
-- 3. It ends with the membership. Many paths end one (the members page, SCIM,
--    an access review, an organization), and none of them can see the row, so
--    the database deletes it: a trigger, SECURITY DEFINER because the act runs
--    as whoever ends the membership.
--
-- Only additions. The build before this one never names the table or the
-- columns, so it runs on either side of this migration.

ALTER TABLE "TenantSecuritySettings" ADD COLUMN "assistantAttachmentsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "TenantSecuritySettings" ADD COLUMN "assistantInstructionsEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AssistantProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "personalInstructions" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantProfile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AssistantProfile_tenantId_userId_key" ON "AssistantProfile"("tenantId", "userId");
CREATE INDEX "AssistantProfile_userId_idx" ON "AssistantProfile"("userId");

ALTER TABLE "AssistantProfile" ADD CONSTRAINT "AssistantProfile_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantProfile" ADD CONSTRAINT "AssistantProfile_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AssistantProfile" TO app_user;
    END IF;
END
$$;

ALTER TABLE "AssistantProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssistantProfile" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AssistantProfile";
CREATE POLICY tenant_isolation ON "AssistantProfile"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AssistantProfile";
CREATE POLICY tenant_isolation_insert ON "AssistantProfile"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AssistantProfile";
CREATE POLICY superuser_bypass ON "AssistantProfile"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS assistant_own_rows ON "AssistantProfile";
CREATE POLICY assistant_own_rows ON "AssistantProfile"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR "userId" = current_setting('app.user_id', true))
    WITH CHECK (current_setting('role') != 'app_user' OR "userId" = current_setting('app.user_id', true));

CREATE OR REPLACE FUNCTION assistant_personal_data_erase() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM "AssistantProfile" WHERE "tenantId" = OLD."tenantId" AND "userId" = OLD."userId";
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tenant_membership_ended_assistant_erase ON "TenantMembership";
CREATE TRIGGER tenant_membership_ended_assistant_erase
    AFTER UPDATE OF "status" ON "TenantMembership"
    FOR EACH ROW
    WHEN (OLD."status" = 'ACTIVE' AND NEW."status" <> 'ACTIVE')
    EXECUTE FUNCTION assistant_personal_data_erase();

DROP TRIGGER IF EXISTS tenant_membership_deleted_assistant_erase ON "TenantMembership";
CREATE TRIGGER tenant_membership_deleted_assistant_erase
    AFTER DELETE ON "TenantMembership"
    FOR EACH ROW
    EXECUTE FUNCTION assistant_personal_data_erase();

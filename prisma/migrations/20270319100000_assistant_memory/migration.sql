-- What the assistant remembers about a person.
--
-- 1. The owner's switch (off) and each person's own switch (on).
-- 2. `AssistantMemory`: short facts one person told the assistant about
--    themselves in one workspace, theirs alone by the same RESTRICTIVE policy as
--    `AssistantProfile`.
-- 3. They end with the membership, like the profile and the saved chats: the
--    trigger function of `20270317100000_assistant_profile` deletes them too.
--
-- Only additions. The build before this one never names the table or the
-- columns, so it runs on either side of this migration.

ALTER TABLE "TenantSecuritySettings" ADD COLUMN "assistantMemoryEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AssistantProfile" ADD COLUMN "usesMemory" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "AssistantMemory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rememberedFact" TEXT NOT NULL,
    "learned" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantMemory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AssistantMemory_tenantId_userId_createdAt_idx" ON "AssistantMemory"("tenantId", "userId", "createdAt");
CREATE INDEX "AssistantMemory_userId_idx" ON "AssistantMemory"("userId");

ALTER TABLE "AssistantMemory" ADD CONSTRAINT "AssistantMemory_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantMemory" ADD CONSTRAINT "AssistantMemory_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AssistantMemory" TO app_user;
    END IF;
END
$$;

ALTER TABLE "AssistantMemory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssistantMemory" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AssistantMemory";
CREATE POLICY tenant_isolation ON "AssistantMemory"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AssistantMemory";
CREATE POLICY tenant_isolation_insert ON "AssistantMemory"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AssistantMemory";
CREATE POLICY superuser_bypass ON "AssistantMemory"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS assistant_own_rows ON "AssistantMemory";
CREATE POLICY assistant_own_rows ON "AssistantMemory"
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
    -- Its turns go with it.
    DELETE FROM "AssistantChat" WHERE "tenantId" = OLD."tenantId" AND "userId" = OLD."userId";
    DELETE FROM "AssistantMemory" WHERE "tenantId" = OLD."tenantId" AND "userId" = OLD."userId";
    RETURN NULL;
END;
$$;

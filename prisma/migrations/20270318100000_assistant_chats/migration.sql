-- Saved chats with the assistant.
--
-- 1. The owner's switch (off) and how long a chat is kept after its last turn
--    (30, 90 or 365 days, 90 at first), and each person's own switch (on).
-- 2. `AssistantChat` and `AssistantChatTurn`: one person's conversations in one
--    workspace, theirs alone by the same RESTRICTIVE policy as
--    `AssistantProfile`. A turn's key to its chat carries the workspace and the
--    person, so it cannot be put into somebody else's chat.
-- 3. They end with the membership, like the profile: the trigger function of
--    `20270317100000_assistant_profile` deletes them too.
--
-- Only additions. The build before this one never names the tables or the
-- columns, so it runs on either side of this migration.

ALTER TABLE "TenantSecuritySettings" ADD COLUMN "assistantChatsEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TenantSecuritySettings" ADD COLUMN "assistantChatKeepDays" INTEGER NOT NULL DEFAULT 90;
ALTER TABLE "TenantSecuritySettings" ADD CONSTRAINT "TenantSecuritySettings_assistant_chat_keep_days"
    CHECK ("assistantChatKeepDays" IN (30, 90, 365));
ALTER TABLE "AssistantProfile" ADD COLUMN "savesChats" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "AssistantChat" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatTitle" TEXT NOT NULL,
    "coversCompliance" BOOLEAN NOT NULL,
    "coversKeys" TEXT[],
    "turnCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastTurnAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantChat_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantChatTurn" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "chatQuestion" TEXT NOT NULL,
    "chatAnswer" TEXT,
    "chatReplay" TEXT,
    "agentId" TEXT,
    "agentRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantChatTurn_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AssistantChat_id_tenantId_userId_key" ON "AssistantChat"("id", "tenantId", "userId");
CREATE INDEX "AssistantChat_tenantId_userId_lastTurnAt_idx" ON "AssistantChat"("tenantId", "userId", "lastTurnAt");
CREATE INDEX "AssistantChat_tenantId_lastTurnAt_idx" ON "AssistantChat"("tenantId", "lastTurnAt");
CREATE INDEX "AssistantChat_userId_idx" ON "AssistantChat"("userId");
CREATE UNIQUE INDEX "AssistantChatTurn_chatId_position_key" ON "AssistantChatTurn"("chatId", "position");
CREATE INDEX "AssistantChatTurn_chatId_tenantId_userId_idx" ON "AssistantChatTurn"("chatId", "tenantId", "userId");
CREATE INDEX "AssistantChatTurn_tenantId_userId_createdAt_idx" ON "AssistantChatTurn"("tenantId", "userId", "createdAt");

ALTER TABLE "AssistantChat" ADD CONSTRAINT "AssistantChat_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantChat" ADD CONSTRAINT "AssistantChat_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantChatTurn" ADD CONSTRAINT "AssistantChatTurn_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantChatTurn" ADD CONSTRAINT "AssistantChatTurn_chatId_tenantId_userId_fkey"
    FOREIGN KEY ("chatId", "tenantId", "userId") REFERENCES "AssistantChat"("id", "tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AssistantChat" TO app_user;
        -- A turn is never changed. Revoked by name: the default privileges grant every new table in full.
        REVOKE UPDATE ON "AssistantChatTurn" FROM app_user;
        GRANT SELECT, INSERT, DELETE ON "AssistantChatTurn" TO app_user;
    END IF;
END
$$;

ALTER TABLE "AssistantChat" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssistantChat" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AssistantChat";
CREATE POLICY tenant_isolation ON "AssistantChat"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AssistantChat";
CREATE POLICY tenant_isolation_insert ON "AssistantChat"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AssistantChat";
CREATE POLICY superuser_bypass ON "AssistantChat"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS assistant_own_rows ON "AssistantChat";
CREATE POLICY assistant_own_rows ON "AssistantChat"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR "userId" = current_setting('app.user_id', true))
    WITH CHECK (current_setting('role') != 'app_user' OR "userId" = current_setting('app.user_id', true));

ALTER TABLE "AssistantChatTurn" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssistantChatTurn" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AssistantChatTurn";
CREATE POLICY tenant_isolation ON "AssistantChatTurn"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AssistantChatTurn";
CREATE POLICY tenant_isolation_insert ON "AssistantChatTurn"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AssistantChatTurn";
CREATE POLICY superuser_bypass ON "AssistantChatTurn"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS assistant_own_rows ON "AssistantChatTurn";
CREATE POLICY assistant_own_rows ON "AssistantChatTurn"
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
    RETURN NULL;
END;
$$;

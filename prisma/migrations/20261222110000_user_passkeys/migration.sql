-- A passkey as a second factor, beside the authenticator app.
--
-- One new table and nothing else: no existing row or column changes, and a
-- container of the previous release never reads it. The public half of the
-- credential is all that is stored.

CREATE TABLE "UserPasskey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "rpId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "signCount" INTEGER NOT NULL DEFAULT 0,
    "transports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "synced" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "UserPasskey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserPasskey_credentialId_key" ON "UserPasskey"("credentialId");
CREATE INDEX "UserPasskey_userId_tenantId_idx" ON "UserPasskey"("userId", "tenantId");
CREATE INDEX "UserPasskey_tenantId_idx" ON "UserPasskey"("tenantId");

ALTER TABLE "UserPasskey" ADD CONSTRAINT "UserPasskey_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UserPasskey" ADD CONSTRAINT "UserPasskey_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A tenant's SYSTEM user never holds a credential (20261029200000).
ALTER TABLE "UserPasskey" ADD CONSTRAINT "UserPasskey_not_system_user"
    CHECK ("userId" NOT LIKE 'sys\_%');

ALTER TABLE "UserPasskey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserPasskey" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "UserPasskey"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "UserPasskey"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "UserPasskey"
    USING (current_setting('role') != 'app_user');

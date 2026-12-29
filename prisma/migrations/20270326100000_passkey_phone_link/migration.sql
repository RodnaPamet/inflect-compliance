-- A passkey on the person's phone, reached by a QR code: the open links.
--
-- One new table and nothing else: no existing row or column changes, and a
-- container of the previous release never reads it. A row lives five minutes
-- and holds hashes only, beside the public half of a passkey being added.

CREATE TABLE "PasskeyPhoneLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "use" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "rpId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "numberHash" TEXT,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "newPasskey" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PasskeyPhoneLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PasskeyPhoneLink_tokenHash_key" ON "PasskeyPhoneLink"("tokenHash");
CREATE UNIQUE INDEX "PasskeyPhoneLink_tenantId_userId_use_key" ON "PasskeyPhoneLink"("tenantId", "userId", "use");
CREATE INDEX "PasskeyPhoneLink_userId_idx" ON "PasskeyPhoneLink"("userId");
CREATE INDEX "PasskeyPhoneLink_expiresAt_idx" ON "PasskeyPhoneLink"("expiresAt");

ALTER TABLE "PasskeyPhoneLink" ADD CONSTRAINT "PasskeyPhoneLink_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PasskeyPhoneLink" ADD CONSTRAINT "PasskeyPhoneLink_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PasskeyPhoneLink" ADD CONSTRAINT "PasskeyPhoneLink_use_known"
    CHECK ("use" IN ('enroll', 'challenge'));
-- A tenant's SYSTEM user never holds a credential (20261029200000).
ALTER TABLE "PasskeyPhoneLink" ADD CONSTRAINT "PasskeyPhoneLink_not_system_user"
    CHECK ("userId" NOT LIKE 'sys\_%');

ALTER TABLE "PasskeyPhoneLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PasskeyPhoneLink" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PasskeyPhoneLink"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "PasskeyPhoneLink"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "PasskeyPhoneLink"
    USING (current_setting('role') != 'app_user');

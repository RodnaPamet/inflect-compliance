-- The notes vault: Markdown notes an administrator chose to keep in the
-- workspace, one more source of the knowledge index.
--
--   KnowledgeVault  at most one per workspace: the chosen folders (encrypted)
--                   and where the current import stands
--   KnowledgeNote   one accepted note: its path and cleaned text (both
--                   encrypted), keyed digests of each, and the digest the
--                   search index covers. A CHECK keeps that one equal to
--                   the note's own, so a changed note reads as not indexed
--
-- A note's chunks are in "KnowledgeChunk", which names its source without a
-- foreign key: NotesVaultRepository.ts deletes them in the transaction that
-- deletes the note. The vault reference is the composite (vaultId, tenantId),
-- so a note can never sit in another workspace's vault, even through a write
-- that bypasses RLS. "importedByUserId" has no foreign key on purpose: it must
-- never block a person's erasure.
--
-- Deploy: two new tables and nothing else. A container still running the
-- previous build does not know them and is not affected.
--
-- Rollback: redeploy the previous image; the tables stay, unread. To remove
-- them, a later migration first deletes the "KnowledgeChunk" rows whose
-- "sourceModel" is 'KnowledgeNote', then drops "KnowledgeNote" and
-- "KnowledgeVault".

-- CreateTable
CREATE TABLE "KnowledgeVault" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vaultFolders" TEXT NOT NULL,
    "currentImportId" TEXT,
    "expectedNotes" INTEGER NOT NULL DEFAULT 0,
    "refusedNotes" INTEGER NOT NULL DEFAULT 0,
    "receivedNotes" INTEGER NOT NULL DEFAULT 0,
    "importStartedAt" TIMESTAMP(3),
    "importFinishedAt" TIMESTAMP(3),
    "importedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeVault_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "KnowledgeVault_counts_check"
        CHECK ("expectedNotes" >= 0 AND "refusedNotes" >= 0 AND "receivedNotes" >= 0)
);

-- CreateTable
CREATE TABLE "KnowledgeNote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vaultId" TEXT NOT NULL,
    "vaultNotePath" TEXT NOT NULL,
    "vaultNoteText" TEXT NOT NULL,
    "pathDigest" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "indexedDigest" TEXT,
    "noteBytes" INTEGER NOT NULL,
    "passagesLeftOut" INTEGER NOT NULL DEFAULT 0,
    "importId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "KnowledgeNote_pathDigest_check" CHECK ("pathDigest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "KnowledgeNote_contentDigest_check" CHECK ("contentDigest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "KnowledgeNote_indexedDigest_check"
        CHECK ("indexedDigest" IS NULL OR "indexedDigest" = "contentDigest"),
    CONSTRAINT "KnowledgeNote_noteBytes_check" CHECK ("noteBytes" BETWEEN 0 AND 102400),
    CONSTRAINT "KnowledgeNote_passagesLeftOut_check" CHECK ("passagesLeftOut" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVault_tenantId_key" ON "KnowledgeVault"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVault_id_tenantId_key" ON "KnowledgeVault"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeNote_tenantId_vaultId_pathDigest_key" ON "KnowledgeNote"("tenantId", "vaultId", "pathDigest");

-- AddForeignKey
ALTER TABLE "KnowledgeVault" ADD CONSTRAINT "KnowledgeVault_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeNote" ADD CONSTRAINT "KnowledgeNote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeNote" ADD CONSTRAINT "KnowledgeNote_vaultId_tenantId_fkey" FOREIGN KEY ("vaultId", "tenantId") REFERENCES "KnowledgeVault"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security: the usual three policies on both tables.

GRANT SELECT, INSERT, UPDATE, DELETE ON "KnowledgeVault" TO app_user;
ALTER TABLE "KnowledgeVault" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "KnowledgeVault" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "KnowledgeVault";
CREATE POLICY tenant_isolation ON "KnowledgeVault"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "KnowledgeVault";
CREATE POLICY tenant_isolation_insert ON "KnowledgeVault"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "KnowledgeVault";
CREATE POLICY superuser_bypass ON "KnowledgeVault"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "KnowledgeNote" TO app_user;
ALTER TABLE "KnowledgeNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "KnowledgeNote" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "KnowledgeNote";
CREATE POLICY tenant_isolation ON "KnowledgeNote"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "KnowledgeNote";
CREATE POLICY tenant_isolation_insert ON "KnowledgeNote"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "KnowledgeNote";
CREATE POLICY superuser_bypass ON "KnowledgeNote"
    USING (current_setting('role') != 'app_user');

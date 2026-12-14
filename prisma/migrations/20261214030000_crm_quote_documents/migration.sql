-- Inflect Business P06.3a: a quote revision's PDF, the links that hand it to
-- a customer, and the seller's record of presenting it.
--
-- A document is rendered once per approved revision and language and stored
-- as a file record; it names the revision's own content hash and template,
-- and is never changed. A link stores only the SHA-256 of its token; its
-- terms are frozen and only a revocation (once) and its open count move. A
-- presentation is the seller's own record of how, when and to whom a
-- revision was presented, written once; the first one on an approved
-- revision is made beside its PRESENT decision. The product sends nothing.
--
-- Additive: two enums and three tables, read and written by CRM alone (no
-- workspace in production holds CRM).

-- CreateEnum
CREATE TYPE "CrmQuoteDocumentLocale" AS ENUM ('BG', 'EN');

-- CreateEnum
CREATE TYPE "CrmQuotePresentationChannel" AS ENUM ('IN_PERSON', 'EMAIL', 'POST', 'PHONE', 'LINK', 'OTHER');


-- CreateTable
CREATE TABLE "CrmQuoteDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "locale" "CrmQuoteDocumentLocale" NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "renderedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmQuoteDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuoteDocumentLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "openCount" INTEGER NOT NULL DEFAULT 0,
    "lastOpenedAt" TIMESTAMP(3),

    CONSTRAINT "CrmQuoteDocumentLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuotePresentation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "channel" "CrmQuotePresentationChannel" NOT NULL,
    "presentedAt" TIMESTAMP(3) NOT NULL,
    "presentedToName" TEXT,
    "presentationNote" TEXT,
    "documentId" TEXT,
    "linkId" TEXT,
    "decisionId" TEXT,
    "contentHash" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmQuotePresentation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmQuoteDocument_tenantId_fileRecordId_idx" ON "CrmQuoteDocument"("tenantId", "fileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDocument_tenantId_id_key" ON "CrmQuoteDocument"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDocument_tenantId_revisionId_locale_key" ON "CrmQuoteDocument"("tenantId", "revisionId", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDocumentLink_tokenHash_key" ON "CrmQuoteDocumentLink"("tokenHash");

-- CreateIndex
CREATE INDEX "CrmQuoteDocumentLink_tenantId_documentId_idx" ON "CrmQuoteDocumentLink"("tenantId", "documentId");

-- CreateIndex
CREATE INDEX "CrmQuoteDocumentLink_tenantId_revisionId_createdAt_idx" ON "CrmQuoteDocumentLink"("tenantId", "revisionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDocumentLink_tenantId_id_key" ON "CrmQuoteDocumentLink"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDocumentLink_tenantId_commandId_key" ON "CrmQuoteDocumentLink"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmQuotePresentation_tenantId_revisionId_presentedAt_idx" ON "CrmQuotePresentation"("tenantId", "revisionId", "presentedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuotePresentation_tenantId_id_key" ON "CrmQuotePresentation"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuotePresentation_tenantId_commandId_key" ON "CrmQuotePresentation"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmQuoteDocument" ADD CONSTRAINT "CrmQuoteDocument_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDocument" ADD CONSTRAINT "CrmQuoteDocument_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDocument" ADD CONSTRAINT "CrmQuoteDocument_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDocumentLink" ADD CONSTRAINT "CrmQuoteDocumentLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDocumentLink" ADD CONSTRAINT "CrmQuoteDocumentLink_tenantId_documentId_fkey" FOREIGN KEY ("tenantId", "documentId") REFERENCES "CrmQuoteDocument"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuotePresentation" ADD CONSTRAINT "CrmQuotePresentation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuotePresentation" ADD CONSTRAINT "CrmQuotePresentation_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "CrmQuoteDocument" ADD CONSTRAINT "CrmQuoteDocument_shape"
    CHECK (
        "contentHash" ~ '^[0-9a-f]{64}$'
        AND "sha256" ~ '^[0-9a-f]{64}$'
        AND "templateVersion" ~ '^crm-quote/[0-9]{1,4}$'
        AND "sizeBytes" > 0
    );

-- A link lives at most 30 days, is revoked by somebody when it is revoked,
-- and has a last-opened time exactly when it has been opened.
ALTER TABLE "CrmQuoteDocumentLink" ADD CONSTRAINT "CrmQuoteDocumentLink_shape"
    CHECK (
        "tokenHash" ~ '^[0-9a-f]{64}$'
        AND "expiresAt" > "createdAt"
        AND "expiresAt" <= "createdAt" + interval '30 days'
        AND (("revokedAt" IS NULL) = ("revokedByUserId" IS NULL))
        AND "openCount" >= 0
        AND (("openCount" = 0) = ("lastOpenedAt" IS NULL))
    );

-- A presentation through a link names the link.
ALTER TABLE "CrmQuotePresentation" ADD CONSTRAINT "CrmQuotePresentation_shape"
    CHECK (
        "contentHash" ~ '^[0-9a-f]{64}$'
        AND ("channel" <> 'LINK' OR "linkId" IS NOT NULL)
    );

-- ─── A document is its approved revision's, written once ───────────────────
-- It names the revision's own quote, content hash and template, the revision
-- has been approved (a decision moved it to APPROVED), and the file record
-- holds the same bytes. Nothing about a document ever changes.
CREATE OR REPLACE FUNCTION crm_quote_document_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev_quote text;
    rev_hash text;
    rev_template text;
    file_sha text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_QUOTE_DOCUMENT_WRITTEN_ONCE: a quote document is never changed';
    END IF;
    SELECT "quoteId", "contentHash", "templateVersion" INTO rev_quote, rev_hash, rev_template
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF rev_quote IS DISTINCT FROM NEW."quoteId" OR rev_hash IS DISTINCT FROM NEW."contentHash"
       OR rev_template IS DISTINCT FROM NEW."templateVersion" THEN
        RAISE EXCEPTION 'CRM_QUOTE_DOCUMENT_REVISION: a document names its revision''s own quote, content hash and template';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmQuoteDecision"
                    WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId"
                      AND "toStatus" = 'APPROVED') THEN
        RAISE EXCEPTION 'CRM_QUOTE_DOCUMENT_NOT_APPROVED: only an approved revision is stored as an offer';
    END IF;
    SELECT "sha256" INTO file_sha
      FROM "FileRecord" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."fileRecordId";
    IF file_sha IS DISTINCT FROM NEW."sha256" THEN
        RAISE EXCEPTION 'CRM_QUOTE_DOCUMENT_FILE: a document names a file record holding its own bytes';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_document_guard ON "CrmQuoteDocument";
CREATE TRIGGER crm_quote_document_guard
    BEFORE INSERT OR UPDATE ON "CrmQuoteDocument"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_document_guard();

-- ─── A link's terms are frozen ─────────────────────────────────────────────
-- It names its document's revision. After it is written only two things
-- move: a revocation, once, and an open, by one, while the link is live,
-- stamped by the database's clock.
CREATE OR REPLACE FUNCTION crm_quote_document_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    doc_revision text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "revisionId" INTO doc_revision
          FROM "CrmQuoteDocument" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."documentId";
        IF doc_revision IS DISTINCT FROM NEW."revisionId" THEN
            RAISE EXCEPTION 'CRM_QUOTE_LINK_REVISION: a link names its document''s own revision';
        END IF;
        IF NEW."revokedAt" IS NOT NULL OR NEW."openCount" <> 0 THEN
            RAISE EXCEPTION 'CRM_QUOTE_LINK_FRESH: a link is written unrevoked and unopened';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'revokedAt' - 'revokedByUserId' - 'openCount' - 'lastOpenedAt')
       IS DISTINCT FROM (to_jsonb(OLD) - 'revokedAt' - 'revokedByUserId' - 'openCount' - 'lastOpenedAt') THEN
        RAISE EXCEPTION 'CRM_QUOTE_LINK_FROZEN: a link''s terms are never changed';
    END IF;
    IF OLD."revokedAt" IS NOT NULL
       AND (NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" OR NEW."revokedByUserId" IS DISTINCT FROM OLD."revokedByUserId") THEN
        RAISE EXCEPTION 'CRM_QUOTE_LINK_REVOKED: a link is revoked once';
    END IF;
    IF NEW."openCount" IS DISTINCT FROM OLD."openCount" THEN
        IF NEW."openCount" <> OLD."openCount" + 1 THEN
            RAISE EXCEPTION 'CRM_QUOTE_LINK_OPEN: an open counts one';
        END IF;
        IF OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL OR OLD."expiresAt" <= (now() AT TIME ZONE 'UTC') THEN
            RAISE EXCEPTION 'CRM_QUOTE_LINK_NOT_LIVE: a revoked or expired link opens nothing';
        END IF;
        -- The database's clock stamps the open, never earlier than the last
        -- one, so two opens racing for the row both count.
        NEW."lastOpenedAt" := GREATEST(
            COALESCE(OLD."lastOpenedAt", '-infinity'::timestamp),
            (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
        );
    ELSIF NEW."lastOpenedAt" IS DISTINCT FROM OLD."lastOpenedAt" THEN
        RAISE EXCEPTION 'CRM_QUOTE_LINK_OPEN: an open counts one, with its time';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_document_link_guard ON "CrmQuoteDocumentLink";
CREATE TRIGGER crm_quote_document_link_guard
    BEFORE INSERT OR UPDATE ON "CrmQuoteDocumentLink"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_document_link_guard();

-- ─── A presentation is its presented revision's, written once ──────────────
-- It names the revision's own quote and hash, is recorded while the revision
-- is PRESENTED, at a time not before the revision and not later than now,
-- and any document, link or decision it names is that revision's (the
-- decision a PRESENT). The one admitted update is a key-rotation sweep
-- re-wrapping an encrypted column.
CREATE OR REPLACE FUNCTION crm_quote_presentation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev_quote text;
    rev_hash text;
    rev_status "CrmQuoteRevisionStatus";
    rev_created timestamp;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'presentedToName' - 'presentationNote')
           IS DISTINCT FROM (to_jsonb(OLD) - 'presentedToName' - 'presentationNote')
           OR (NEW."presentedToName" IS DISTINCT FROM OLD."presentedToName"
               AND NOT (OLD."presentedToName" ~ '^v[12]:' AND NEW."presentedToName" ~ '^v2:'))
           OR (NEW."presentationNote" IS DISTINCT FROM OLD."presentationNote"
               AND NOT (OLD."presentationNote" ~ '^v[12]:' AND NEW."presentationNote" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_WRITTEN_ONCE: a presentation record is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "quoteId", "contentHash", "status", "createdAt" INTO rev_quote, rev_hash, rev_status, rev_created
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF rev_quote IS DISTINCT FROM NEW."quoteId" OR rev_hash IS DISTINCT FROM NEW."contentHash" THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_REVISION: a presentation names its revision''s own quote and content hash';
    END IF;
    IF rev_status IS DISTINCT FROM 'PRESENTED' THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_STATE: a presentation is recorded on a presented revision, not %', rev_status;
    END IF;
    IF NEW."presentedAt" < rev_created OR NEW."presentedAt" > (now() AT TIME ZONE 'UTC') + interval '5 minutes' THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_TIME: a revision is presented after it was written, and not later than now';
    END IF;
    IF NEW."documentId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDocument"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."documentId" AND "revisionId" = NEW."revisionId") THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_DOCUMENT: a presentation names its revision''s own document';
    END IF;
    IF NEW."linkId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDocumentLink"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId" AND "revisionId" = NEW."revisionId") THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_LINK: a presentation names its revision''s own link';
    END IF;
    IF NEW."decisionId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDecision"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."decisionId" AND "revisionId" = NEW."revisionId"
           AND "action" = 'PRESENT') THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_DECISION: a presentation names its revision''s own PRESENT decision';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_presentation_guard ON "CrmQuotePresentation";
CREATE TRIGGER crm_quote_presentation_guard
    BEFORE INSERT OR UPDATE ON "CrmQuotePresentation"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_presentation_guard();

-- None of the three is deleted by the application. A tenant purge, run by
-- the owning role's referential actions, removes them with their revision.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmQuoteDocument" TO app_user;
        REVOKE DELETE ON "CrmQuoteDocument" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmQuoteDocumentLink" TO app_user;
        REVOKE DELETE ON "CrmQuoteDocumentLink" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmQuotePresentation" TO app_user;
        REVOKE DELETE ON "CrmQuotePresentation" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P06.2's table.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmQuoteDocument', 'CrmQuoteDocumentLink', 'CrmQuotePresentation'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;

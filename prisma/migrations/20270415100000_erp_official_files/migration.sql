-- The official files ERP writes for НАП and НОИ (Inflect Business P32), kept
-- as they were written, and what those files state about the employer.
-- Nothing already stored is changed.

CREATE TABLE "ErpOfficialFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fileSubject" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "layoutCode" TEXT NOT NULL,
    "layoutSha256" TEXT NOT NULL,
    "writerCode" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "officialName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "officialFileBase64" TEXT NOT NULL,
    "producedByUserId" TEXT NOT NULL,
    "producedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpOfficialFile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpOfficialFile_tenantId_subjectId_layoutCode_layoutSha256__key"
    ON "ErpOfficialFile"("tenantId", "subjectId", "layoutCode", "layoutSha256", "writerCode", "contentHash");
CREATE INDEX "ErpOfficialFile_tenantId_bookId_idx" ON "ErpOfficialFile"("tenantId", "bookId");
ALTER TABLE "ErpOfficialFile" ADD CONSTRAINT "ErpOfficialFile_tenantId_bookId_fkey"
    FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpOfficialFile" ADD CONSTRAINT "ErpOfficialFile_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpOfficialFile" ADD CONSTRAINT "ErpOfficialFile_shape" CHECK (
    "fileSubject" IN ('DECLARATION', 'NOI_CERTIFICATE', 'EMPLOYMENT_RECORD', 'YEAR_STATEMENT')
    AND "layoutSha256" ~ '^[0-9a-f]{64}$' AND "fileSha256" ~ '^[0-9a-f]{64}$'
    AND "byteLength" BETWEEN 1 AND 20971520
);

CREATE OR REPLACE FUNCTION erp_official_file_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['officialFileBase64']) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: an official file is kept as it was written';
    END IF;
    PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the book is not in this workspace';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_official_file_guard BEFORE INSERT OR UPDATE ON "ErpOfficialFile"
    FOR EACH ROW EXECUTE FUNCTION erp_official_file_guard();

-- ─── What official files state about the employer ───────────────────────────

ALTER TABLE "ErpDeclarationEmployerDetail" ADD COLUMN "employerFilingDetails" TEXT;

-- As before, and a new key's ciphertext too now that the row holds some.
CREATE OR REPLACE FUNCTION erp_declaration_book_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND current_user <> 'app_user'
       AND erp_hr_only_rewraps(to_jsonb(OLD) - 'updatedAt', to_jsonb(NEW) - 'updatedAt', ARRAY['employerFilingDetails']) THEN
        RETURN NEW;
    END IF;
    PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the book is not in this workspace';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW."bookId" IS DISTINCT FROM OLD."bookId" OR NEW."version" <> OLD."version" + 1) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_DETAIL_FIXED: a detail belongs to one book, and a change names the version it read';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── Grants and row-level security ─────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpOfficialFile" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpOfficialFile" FROM app_user;
        GRANT UPDATE ("employerFilingDetails") ON "ErpDeclarationEmployerDetail" TO app_user;
    END IF;
END
$$;

ALTER TABLE "ErpOfficialFile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpOfficialFile" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpOfficialFile" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpOfficialFile" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpOfficialFile" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpOfficialFile" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

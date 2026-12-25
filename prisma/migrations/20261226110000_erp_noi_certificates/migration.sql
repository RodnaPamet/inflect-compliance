-- Inflect Business P24: certificates to НОИ. The documents employees hand over
-- for a benefit, who may sign for an employer, and each certificate as it was
-- prepared, approved, filed and answered.
--
-- Three new tables, all empty, all retained by the tenant purge (U21), with
-- foreign keys only to Tenant, ErpBook, ErpEmployment, ErpAbsence and each
-- other. One new foreign key joins an attempt to the certificate it files.
--
-- The guards read the evidence themselves: a certificate is written once and
-- approved by somebody who neither prepared nor submitted it; it is presented
-- once, then corrected or deleted; an attempt files an approved one by a
-- mandate in force; and НОИ's answer is written once, from a settled attempt.
--
-- FORWARD-ONLY. Rolling the application back leaves the tables unread.

-- ─── Tables, indexes, references ───────────────────────────────────────────

-- CreateTable
CREATE TABLE "ErpSickDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "absenceId" TEXT,
    "documentKind" TEXT NOT NULL,
    "documentStatus" TEXT NOT NULL DEFAULT 'RECORDED',
    "presentedOn" DATE NOT NULL,
    "dueOn" DATE NOT NULL,
    "sickDocumentDetails" TEXT NOT NULL,
    "sickNumberHash" TEXT NOT NULL,
    "sickDocumentHash" TEXT NOT NULL,
    "insuredServiceStatement" TEXT,
    "serviceStatedByUserId" TEXT,
    "serviceStatedAt" TIMESTAMP(3),
    "sickHoldReference" TEXT,
    "heldByUserId" TEXT,
    "heldAt" TIMESTAMP(3),
    "releasedByUserId" TEXT,
    "releasedAt" TIMESTAMP(3),
    "withdrawalCode" TEXT,
    "withdrawnByUserId" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSickDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpNoiMandate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "signerUserId" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceSha256" TEXT NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "requestedByUserId" TEXT NOT NULL,
    "activatedByUserId" TEXT,
    "activatedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revocationCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpNoiMandate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpNoiCertificate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "annex" TEXT NOT NULL,
    "recordCode" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "aboutCertificateId" TEXT,
    "certificatePayload" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "accountHash" TEXT,
    "warningCodes" TEXT[],
    "acceptedWarnings" TEXT[],
    "dueOn" DATE NOT NULL,
    "certificateStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "discardCode" TEXT,
    "certificateResult" TEXT NOT NULL DEFAULT 'PENDING',
    "resultCodes" TEXT[],
    "acceptedReference" TEXT,
    "resultAt" TIMESTAMP(3),
    "refileDueDay" DATE,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpNoiCertificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpSickDocument_tenantId_bookId_documentStatus_dueOn_idx" ON "ErpSickDocument"("tenantId", "bookId", "documentStatus", "dueOn");

-- CreateIndex
CREATE INDEX "ErpSickDocument_tenantId_employmentId_idx" ON "ErpSickDocument"("tenantId", "employmentId");

-- CreateIndex
CREATE INDEX "ErpSickDocument_tenantId_absenceId_idx" ON "ErpSickDocument"("tenantId", "absenceId");

-- CreateIndex
CREATE INDEX "ErpSickDocument_tenantId_sickNumberHash_idx" ON "ErpSickDocument"("tenantId", "sickNumberHash");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSickDocument_tenantId_commandId_key" ON "ErpSickDocument"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpNoiMandate_tenantId_bookId_signerUserId_idx" ON "ErpNoiMandate"("tenantId", "bookId", "signerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpNoiMandate_tenantId_commandId_key" ON "ErpNoiMandate"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpNoiCertificate_tenantId_bookId_certificateStatus_idx" ON "ErpNoiCertificate"("tenantId", "bookId", "certificateStatus");

-- CreateIndex
CREATE INDEX "ErpNoiCertificate_tenantId_employmentId_idx" ON "ErpNoiCertificate"("tenantId", "employmentId");

-- CreateIndex
CREATE INDEX "ErpNoiCertificate_tenantId_documentId_idx" ON "ErpNoiCertificate"("tenantId", "documentId");

-- CreateIndex
CREATE INDEX "ErpNoiCertificate_tenantId_aboutCertificateId_idx" ON "ErpNoiCertificate"("tenantId", "aboutCertificateId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpNoiCertificate_tenantId_commandId_key" ON "ErpNoiCertificate"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpNoiCertificate_documentId_sequence_key" ON "ErpNoiCertificate"("documentId", "sequence");

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttempt" ADD CONSTRAINT "ErpDeclarationAttempt_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "ErpNoiCertificate"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpSickDocument" ADD CONSTRAINT "ErpSickDocument_absenceId_fkey" FOREIGN KEY ("absenceId") REFERENCES "ErpAbsence"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpSickDocument" ADD CONSTRAINT "ErpSickDocument_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSickDocument" ADD CONSTRAINT "ErpSickDocument_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSickDocument" ADD CONSTRAINT "ErpSickDocument_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNoiMandate" ADD CONSTRAINT "ErpNoiMandate_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNoiMandate" ADD CONSTRAINT "ErpNoiMandate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_aboutCertificateId_fkey" FOREIGN KEY ("aboutCertificateId") REFERENCES "ErpNoiCertificate"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ErpSickDocument"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── One at a time ─────────────────────────────────────────────────────────
CREATE UNIQUE INDEX "ErpSickDocument_one_live_number" ON "ErpSickDocument" ("tenantId", "employmentId", "sickNumberHash")
    WHERE "documentStatus" <> 'CANCELLED';
CREATE UNIQUE INDEX "ErpNoiCertificate_one_unsettled" ON "ErpNoiCertificate" ("documentId")
    WHERE "certificateStatus" <> 'DISCARDED' AND "certificateResult" = 'PENDING';

-- ─── What a row may say ────────────────────────────────────────────────────
ALTER TABLE "ErpSickDocument"
    ADD CONSTRAINT "ErpSickDocument_words" CHECK (
        "documentKind" IN ('SICK_NOTE', 'BENEFIT_APPLICATION')
        AND "documentStatus" IN ('RECORDED', 'ON_HOLD', 'ANNULLED', 'CANCELLED')
        AND ("withdrawalCode" IS NULL OR "withdrawalCode" IN ('ISSUER_ANNULLED', 'REISSUED', 'RECORDED_IN_ERROR'))
        AND "dueOn" > "presentedOn" AND "version" >= 1),
    ADD CONSTRAINT "ErpSickDocument_states" CHECK (
        (("documentStatus" IN ('ANNULLED', 'CANCELLED')) = ("withdrawnAt" IS NOT NULL))
        AND (("withdrawnAt" IS NULL) = ("withdrawnByUserId" IS NULL)) AND (("withdrawnAt" IS NULL) = ("withdrawalCode" IS NULL))
        AND ("documentStatus" <> 'CANCELLED' OR "withdrawalCode" = 'RECORDED_IN_ERROR')
        AND ("documentStatus" <> 'ANNULLED' OR "withdrawalCode" IN ('ISSUER_ANNULLED', 'REISSUED'))
        AND ("documentStatus" <> 'ON_HOLD' OR ("heldAt" IS NOT NULL AND "releasedAt" IS NULL))
        AND (("heldAt" IS NULL) = ("heldByUserId" IS NULL)) AND (("releasedAt" IS NULL) = ("releasedByUserId" IS NULL))
        AND ("releasedAt" IS NULL OR "heldAt" IS NOT NULL)
        AND (("serviceStatedAt" IS NULL) = ("insuredServiceStatement" IS NULL)) AND (("serviceStatedAt" IS NULL) = ("serviceStatedByUserId" IS NULL))
        AND ("absenceId" IS NULL OR "documentKind" = 'SICK_NOTE'));
ALTER TABLE "ErpNoiMandate"
    ADD CONSTRAINT "ErpNoiMandate_shape" CHECK (
        char_length("evidenceReference") BETWEEN 3 AND 500 AND "evidenceSha256" ~ '^[0-9a-f]{64}$'
        AND ("validTo" IS NULL OR "validTo" >= "validFrom") AND "version" >= 1
        AND ("revocationCode" IS NULL OR "revocationCode" IN ('EMPLOYER_WITHDREW', 'SIGNER_LEFT', 'REPLACED', 'RECORDED_IN_ERROR'))),
    ADD CONSTRAINT "ErpNoiMandate_four_eyes" CHECK (
        (("activatedAt" IS NULL) = ("activatedByUserId" IS NULL))
        AND ("activatedByUserId" IS NULL OR "activatedByUserId" <> "requestedByUserId")
        AND (("revokedAt" IS NULL) = ("revokedByUserId" IS NULL)) AND (("revokedAt" IS NULL) = ("revocationCode" IS NULL)));
ALTER TABLE "ErpNoiCertificate"
    ADD CONSTRAINT "ErpNoiCertificate_words" CHECK (
        "annex" IN ('ANNEX_9', 'ANNEX_10') AND "recordCode" IN ('PRESENT', 'CORRECT', 'DELETE')
        AND "certificateStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISCARDED')
        AND "certificateResult" IN ('PENDING', 'ACCEPTED', 'RETURNED')
        AND ("discardCode" IS NULL OR "discardCode" IN ('PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'NOT_SUBMITTED'))
        AND "sequence" >= 1 AND "version" >= 1 AND (("recordCode" = 'PRESENT') = ("aboutCertificateId" IS NULL))
        AND "acceptedWarnings" <@ "warningCodes"),
    ADD CONSTRAINT "ErpNoiCertificate_states" CHECK (
        (("submittedAt" IS NULL) = ("submittedByUserId" IS NULL)) AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
        AND ("certificateStatus" <> 'DRAFT' OR ("submittedAt" IS NULL AND "decidedAt" IS NULL))
        AND ("certificateStatus" NOT IN ('PENDING_APPROVAL', 'APPROVED') OR "submittedAt" IS NOT NULL)
        AND ("certificateStatus" <> 'PENDING_APPROVAL' OR "decidedAt" IS NULL)
        AND ("certificateStatus" <> 'APPROVED' OR ("decidedAt" IS NOT NULL AND "warningCodes" <@ "acceptedWarnings"))
        AND (("certificateStatus" = 'DISCARDED') = ("discardCode" IS NOT NULL))),
    ADD CONSTRAINT "ErpNoiCertificate_four_eyes" CHECK (
        "certificateStatus" <> 'APPROVED' OR ("decidedByUserId" <> "preparedByUserId" AND "decidedByUserId" <> "submittedByUserId")),
    ADD CONSTRAINT "ErpNoiCertificate_result" CHECK (
        (("certificateResult" = 'PENDING') = ("resultAt" IS NULL))
        AND ("certificateResult" = 'PENDING' OR "certificateStatus" = 'APPROVED')
        AND (("certificateResult" = 'ACCEPTED') = ("acceptedReference" IS NOT NULL))
        AND (("certificateResult" = 'RETURNED') = ("refileDueDay" IS NOT NULL))
        AND ("certificateResult" <> 'RETURNED' OR cardinality("resultCodes") > 0));

-- ─── Documents ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_sick_document_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    fixed text[] := ARRAY['id', 'tenantId', 'bookId', 'employmentId', 'documentKind', 'recordedByUserId', 'commandId', 'commandHash', 'createdAt'];
    k text;
    a record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- The product's role holds these columns, so only the owning role, which rotates keys, re-wraps them.
        IF current_user <> 'app_user' AND erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['sickDocumentDetails', 'insuredServiceStatement', 'sickHoldReference']) THEN
            RETURN NEW;
        END IF;
        FOREACH k IN ARRAY fixed LOOP
            IF (to_jsonb(OLD) -> k) IS DISTINCT FROM (to_jsonb(NEW) -> k) THEN
                RAISE EXCEPTION 'ERP_BENEFIT_FIXED: whose document it is never changes';
            END IF;
        END LOOP;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_BENEFIT_VERSION: a document moves one version at a time';
        END IF;
        IF OLD."documentStatus" IN ('ANNULLED', 'CANCELLED') THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a withdrawn document is final';
        END IF;
        IF OLD."documentStatus" <> NEW."documentStatus" AND NOT (
               (OLD."documentStatus" = 'RECORDED' AND NEW."documentStatus" = 'ON_HOLD')
            OR (OLD."documentStatus" = 'ON_HOLD' AND NEW."documentStatus" = 'RECORDED' AND NEW."releasedAt" IS NOT NULL)
            OR NEW."documentStatus" IN ('ANNULLED', 'CANCELLED')) THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a document does not move from % to %', OLD."documentStatus", NEW."documentStatus";
        END IF;
    ELSIF NEW."documentStatus" <> 'RECORDED' OR NEW."version" <> 1 THEN
        RAISE EXCEPTION 'ERP_BENEFIT_STEP: a document starts as recorded';
    END IF;
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_BENEFIT_CROSS_TENANT: the employment is not with this employer';
        END IF;
    END IF;
    IF NEW."absenceId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."absenceId" IS DISTINCT FROM OLD."absenceId") THEN
        SELECT "tenantId", "employmentId", "absenceKind"::text AS kind, "absenceStatus"::text AS status INTO a FROM "ErpAbsence" WHERE "id" = NEW."absenceId";
        IF NOT FOUND OR a."tenantId" <> NEW."tenantId" OR a."employmentId" <> NEW."employmentId" OR a.kind <> 'SICKNESS' OR a.status <> 'APPROVED' THEN
            RAISE EXCEPTION 'ERP_BENEFIT_ABSENCE: a sick note explains an approved absence of the same employment';
        END IF;
    END IF;
    -- One number is one person's: the same note may be recorded once for each
    -- of their employments and never for somebody else.
    IF NEW."documentKind" = 'SICK_NOTE' AND NEW."documentStatus" <> 'CANCELLED' AND (TG_OP = 'INSERT' OR NEW."sickNumberHash" <> OLD."sickNumberHash") THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-sick-number:' || NEW."tenantId" || ':' || NEW."sickNumberHash"));
        PERFORM 1 FROM "ErpSickDocument" o JOIN "ErpEmployment" oe ON oe."id" = o."employmentId", "ErpEmployment" me
          WHERE me."id" = NEW."employmentId" AND o."tenantId" = NEW."tenantId" AND o."sickNumberHash" = NEW."sickNumberHash"
            AND o."id" <> NEW."id" AND o."documentStatus" <> 'CANCELLED' AND oe."employeeId" <> me."employeeId";
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_BENEFIT_NUMBER_TAKEN: this number is recorded for somebody else';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_sick_document_guard BEFORE INSERT OR UPDATE ON "ErpSickDocument" FOR EACH ROW EXECUTE FUNCTION erp_sick_document_guard();

-- ─── Mandates ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_noi_mandate_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['activatedByUserId', 'activatedAt', 'revokedByUserId', 'revokedAt', 'revocationCode', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_BENEFIT_CROSS_TENANT: the book is not in this workspace';
        END IF;
        IF NEW."activatedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a mandate starts as a request';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: whom a mandate names never changes, and versions move by one';
    END IF;
    IF OLD."revokedAt" IS NOT NULL
       OR (OLD."activatedAt" IS NOT NULL AND (NEW."activatedAt" IS DISTINCT FROM OLD."activatedAt" OR NEW."activatedByUserId" IS DISTINCT FROM OLD."activatedByUserId")) THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: a recorded step is never rewritten';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_noi_mandate_guard BEFORE INSERT OR UPDATE ON "ErpNoiMandate" FOR EACH ROW EXECUTE FUNCTION erp_noi_mandate_guard();

-- Whether a mandate lets somebody file for an employer today, by its own calendar.
CREATE OR REPLACE FUNCTION erp_noi_mandate_live(mandate text, tenant text, book text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM "ErpNoiMandate" m
      WHERE m."id" = mandate AND m."tenantId" = tenant AND m."bookId" = book AND m."activatedAt" IS NOT NULL AND m."revokedAt" IS NULL
        AND (now() AT TIME ZONE 'Europe/Sofia')::date >= m."validFrom"
        AND (m."validTo" IS NULL OR (now() AT TIME ZONE 'Europe/Sofia')::date <= m."validTo"));
$$;

-- ─── Certificates ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_noi_certificate_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['certificateStatus', 'submittedByUserId', 'submittedAt', 'decidedByUserId', 'decidedAt', 'discardCode', 'acceptedWarnings',
                           'certificateResult', 'resultCodes', 'acceptedReference', 'resultAt', 'refileDueDay', 'version'];
    result_only text[] := ARRAY['certificateResult', 'resultCodes', 'acceptedReference', 'resultAt', 'refileDueDay', 'version'];
    d record;
    standing record;
    t record;
    last_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "tenantId", "bookId", "employmentId", "documentKind", "documentStatus" INTO d FROM "ErpSickDocument" WHERE "id" = NEW."documentId" FOR SHARE;
        IF NOT FOUND OR d."tenantId" <> NEW."tenantId" OR d."bookId" <> NEW."bookId" OR d."employmentId" <> NEW."employmentId"
           OR (d."documentKind" = 'SICK_NOTE') <> (NEW."annex" = 'ANNEX_9') THEN
            RAISE EXCEPTION 'ERP_BENEFIT_CROSS_TENANT: the document is not of this employment, or takes another annex';
        END IF;
        SELECT COALESCE(max("sequence"), 0) INTO last_number FROM "ErpNoiCertificate" WHERE "documentId" = NEW."documentId";
        IF NEW."sequence" <> last_number + 1 OR NEW."certificateStatus" <> 'DRAFT' OR NEW."certificateResult" <> 'PENDING' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a certificate starts as a draft, and a document''s are numbered in order';
        END IF;
        IF NEW."recordCode" <> 'DELETE' AND d."documentStatus" <> 'RECORDED' THEN
            RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: a document on hold or withdrawn is certified by nothing but a deletion';
        END IF;
        SELECT "id", "recordCode" INTO standing FROM "ErpNoiCertificate"
          WHERE "documentId" = NEW."documentId" AND "certificateResult" = 'ACCEPTED' ORDER BY "sequence" DESC LIMIT 1;
        IF (standing."id" IS NULL OR standing."recordCode" = 'DELETE') <> (NEW."recordCode" = 'PRESENT')
           OR (NEW."recordCode" <> 'PRESENT' AND NEW."aboutCertificateId" IS DISTINCT FROM standing."id") THEN
            RAISE EXCEPTION 'ERP_BENEFIT_RECORD_CODE: a certificate is presented once, and only an accepted one is corrected or deleted';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['certificatePayload']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: what a certificate says is never changed';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BENEFIT_VERSION: a certificate moves one version at a time';
    END IF;
    IF NEW."certificateResult" <> OLD."certificateResult" THEN
        IF OLD."certificateResult" <> 'PENDING' OR (to_jsonb(NEW) - result_only) IS DISTINCT FROM (to_jsonb(OLD) - result_only) THEN
            RAISE EXCEPTION 'ERP_BENEFIT_FIXED: an answer is written once';
        END IF;
        SELECT "attemptStatus", "incomingNumber" INTO t FROM "ErpDeclarationAttempt" WHERE "certificateId" = NEW."id" ORDER BY "attemptNo" DESC LIMIT 1;
        IF NOT FOUND
           OR (NEW."certificateResult" = 'ACCEPTED' AND (t."attemptStatus" <> 'ACCEPTED' OR NEW."acceptedReference" IS DISTINCT FROM t."incomingNumber"))
           OR (NEW."certificateResult" = 'RETURNED' AND t."attemptStatus" <> 'REJECTED') THEN
            RAISE EXCEPTION 'ERP_BENEFIT_NOT_DECIDED: a certificate''s result comes from the decision on its filing';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT ((OLD."certificateStatus" = 'DRAFT' AND NEW."certificateStatus" IN ('PENDING_APPROVAL', 'DISCARDED'))
         OR (OLD."certificateStatus" = 'PENDING_APPROVAL' AND NEW."certificateStatus" IN ('APPROVED', 'DISCARDED'))
         OR (OLD."certificateStatus" = 'APPROVED' AND OLD."certificateResult" = 'PENDING' AND NEW."certificateStatus" = 'DISCARDED'))
       OR NEW."resultCodes" IS DISTINCT FROM OLD."resultCodes" THEN
        RAISE EXCEPTION 'ERP_BENEFIT_STEP: a certificate does not move from % to %', OLD."certificateStatus", NEW."certificateStatus";
    END IF;
    IF OLD."submittedAt" IS NOT NULL AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR (NEW."certificateStatus" <> 'APPROVED' AND NEW."acceptedWarnings" IS DISTINCT FROM OLD."acceptedWarnings") THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."certificateStatus" = 'APPROVED' AND NEW."recordCode" <> 'DELETE' AND NOT EXISTS (
        SELECT 1 FROM "ErpSickDocument" WHERE "id" = NEW."documentId" AND "documentStatus" = 'RECORDED') THEN
        RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: the document is on hold or withdrawn';
    END IF;
    IF OLD."certificateStatus" = 'APPROVED' AND EXISTS (
        SELECT 1 FROM "ErpDeclarationAttempt" WHERE "certificateId" = NEW."id" AND "attemptStatus" <> 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_BENEFIT_ATTEMPT_OPEN: an attempt to file this was made';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_noi_certificate_guard BEFORE INSERT OR UPDATE ON "ErpNoiCertificate" FOR EACH ROW EXECUTE FUNCTION erp_noi_certificate_guard();

-- ─── Attempts ──────────────────────────────────────────────────────────────
-- The guard of the previous migration, with one branch more for a certificate:
-- what is filed is approved, unanswered and of a document still valid, by a
-- mandate in force when the attempt is made and when it leaves.
CREATE OR REPLACE FUNCTION erp_declaration_attempt_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['attemptStatus', 'ownerUserId', 'dispatchedAt', 'dispatchedByUserId', 'incomingNumber', 'receivedAt', 'settledAt', 'refileDueDay', 'version'];
    d record;
    e record;
    c record;
BEGIN
    IF NEW."declarationId" IS NOT NULL THEN
        SELECT "tenantId", "bookId", "declarationKind", "periodLabel", "declarationStatus", "settledOutcome", "contentHash", "recordCount", "columnCount"
          INTO d FROM "ErpDeclaration" WHERE "id" = NEW."declarationId";
    END IF;
    IF NEW."certificateId" IS NOT NULL THEN
        SELECT n."tenantId", n."bookId", n."annex", n."recordCode", n."certificateStatus", n."certificateResult", n."contentHash", s."documentStatus"
          INTO c FROM "ErpNoiCertificate" n JOIN "ErpSickDocument" s ON s."id" = n."documentId" WHERE n."id" = NEW."certificateId";
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."attemptStatus" <> 'READY' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: an attempt starts ready';
        END IF;
        IF NEW."declarationId" IS NOT NULL THEN
            IF d."tenantId" IS DISTINCT FROM NEW."tenantId" OR d."bookId" IS DISTINCT FROM NEW."bookId" OR d."declarationStatus" IS DISTINCT FROM 'APPROVED'
               OR d."settledOutcome" IS NOT NULL OR d."contentHash" IS DISTINCT FROM NEW."contentHash"
               OR (NEW."attemptService" = 'NAP_D1' AND d."recordCount" = 0) OR (NEW."attemptService" = 'NAP_D6' AND d."columnCount" = 0) THEN
                RAISE EXCEPTION 'ERP_DECLARATION_NOT_APPROVED: an attempt files an approved declaration that is not settled';
            END IF;
            IF erp_declaration_disputed(d."tenantId", d."bookId", d."declarationKind", d."periodLabel") THEN
                RAISE EXCEPTION 'ERP_DECLARATION_DISPUTED: this month''s filing is in doubt';
            END IF;
            IF NEW."attemptNo" > 1 AND NOT EXISTS (
                SELECT 1 FROM "ErpDeclarationAttempt" o WHERE o."id" = NEW."replacesAttemptId" AND o."declarationId" = NEW."declarationId"
                   AND o."attemptService" = NEW."attemptService" AND o."attemptNo" = NEW."attemptNo" - 1 AND o."attemptStatus" = 'NOT_SENT') THEN
                RAISE EXCEPTION 'ERP_DECLARATION_ATTEMPT_OPEN: only what was never sent is tried again';
            END IF;
        END IF;
        IF NEW."certificateId" IS NOT NULL THEN
            IF c."tenantId" IS DISTINCT FROM NEW."tenantId" OR c."bookId" IS DISTINCT FROM NEW."bookId" OR c."certificateStatus" IS DISTINCT FROM 'APPROVED'
               OR c."certificateResult" IS DISTINCT FROM 'PENDING' OR c."contentHash" IS DISTINCT FROM NEW."contentHash"
               OR NEW."attemptService" <> (CASE c."annex" WHEN 'ANNEX_9' THEN 'NOI_ANNEX_9' ELSE 'NOI_ANNEX_10' END) THEN
                RAISE EXCEPTION 'ERP_DECLARATION_NOT_APPROVED: an attempt files an approved certificate that is not answered';
            END IF;
            IF c."recordCode" <> 'DELETE' AND c."documentStatus" <> 'RECORDED' THEN
                RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: the document is on hold or withdrawn';
            END IF;
            IF NOT erp_noi_mandate_live(NEW."authorityId", NEW."tenantId", NEW."bookId") THEN
                RAISE EXCEPTION 'ERP_BENEFIT_MANDATE_NOT_LIVE: nobody may file for this employer under this mandate';
            END IF;
            IF NEW."attemptNo" > 1 AND NOT EXISTS (
                SELECT 1 FROM "ErpDeclarationAttempt" o WHERE o."id" = NEW."replacesAttemptId" AND o."certificateId" = NEW."certificateId"
                   AND o."attemptService" = NEW."attemptService" AND o."attemptNo" = NEW."attemptNo" - 1 AND o."attemptStatus" = 'NOT_SENT') THEN
                RAISE EXCEPTION 'ERP_DECLARATION_ATTEMPT_OPEN: only what was never sent is tried again';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: what an attempt files never changes, and versions move by one';
    END IF;
    IF OLD."attemptStatus" IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a settled attempt is final';
    END IF;
    SELECT "eventKind", "fromStatus", "toStatus", "incomingNumber", "ownerUserId" INTO e FROM "ErpDeclarationAttemptEvent"
     WHERE "attemptId" = NEW."id" AND "attemptVersion" = NEW."version";
    IF NOT FOUND OR e."fromStatus" IS DISTINCT FROM OLD."attemptStatus" OR e."toStatus" IS DISTINCT FROM NEW."attemptStatus"
       OR e."ownerUserId" IS DISTINCT FROM NEW."ownerUserId"
       OR (NEW."attemptStatus" = 'RECEIVED' AND e."incomingNumber" IS DISTINCT FROM NEW."incomingNumber" AND e."eventKind" = 'RECEIPT') THEN
        RAISE EXCEPTION 'ERP_DECLARATION_STEP: a step is written to the history first';
    END IF;
    IF OLD."dispatchedAt" IS NOT NULL AND (NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" OR NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId")
       OR OLD."receivedAt" IS NOT NULL AND (NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt" OR NEW."incomingNumber" IS DISTINCT FROM OLD."incomingNumber")
          AND NOT (e."eventKind" = 'RECEIPT_WITHDRAWN' AND NEW."receivedAt" IS NULL AND NEW."incomingNumber" IS NULL AND e."incomingNumber" IS NOT DISTINCT FROM OLD."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a recorded step is never rewritten';
    END IF;
    -- Asked apart: a certificate's attempt read no declaration, and naming its
    -- fields in one condition with the test for one fails.
    IF NEW."declarationId" IS NOT NULL THEN
        IF NEW."attemptStatus" = 'DISPATCHING' AND OLD."attemptStatus" = 'READY'
           AND erp_declaration_disputed(d."tenantId", d."bookId", d."declarationKind", d."periodLabel") THEN
            RAISE EXCEPTION 'ERP_DECLARATION_DISPUTED: this month''s filing is in doubt';
        END IF;
    END IF;
    IF NEW."certificateId" IS NOT NULL THEN
        IF NEW."attemptStatus" = 'PARTLY_ACCEPTED' THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: one certificate is accepted or returned whole';
        END IF;
        IF NEW."attemptStatus" = 'DISPATCHING' AND OLD."attemptStatus" = 'READY' THEN
            IF NOT erp_noi_mandate_live(NEW."authorityId", NEW."tenantId", NEW."bookId") THEN
                RAISE EXCEPTION 'ERP_BENEFIT_MANDATE_NOT_LIVE: nobody may file for this employer under this mandate';
            END IF;
            IF c."recordCode" <> 'DELETE' AND c."documentStatus" <> 'RECORDED' THEN
                RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: the document is on hold or withdrawn';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- ─── Grants ────────────────────────────────────────────────────────────────
-- The rotation sweeps re-wrap as the owning role, so the product role may
-- update only the columns a step moves.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpSickDocument", "ErpNoiMandate", "ErpNoiCertificate" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpSickDocument", "ErpNoiMandate", "ErpNoiCertificate" FROM app_user;
        GRANT UPDATE ("absenceId", "documentStatus", "presentedOn", "dueOn", "sickDocumentDetails", "sickNumberHash", "sickDocumentHash",
            "insuredServiceStatement", "serviceStatedByUserId", "serviceStatedAt", "sickHoldReference", "heldByUserId", "heldAt",
            "releasedByUserId", "releasedAt", "withdrawalCode", "withdrawnByUserId", "withdrawnAt", "version") ON "ErpSickDocument" TO app_user;
        GRANT UPDATE ("activatedByUserId", "activatedAt", "revokedByUserId", "revokedAt", "revocationCode", "version") ON "ErpNoiMandate" TO app_user;
        GRANT UPDATE ("certificateStatus", "submittedByUserId", "submittedAt", "decidedByUserId", "decidedAt", "discardCode", "acceptedWarnings",
            "certificateResult", "resultCodes", "acceptedReference", "resultAt", "refileDueDay", "version") ON "ErpNoiCertificate" TO app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpSickDocument', 'ErpNoiMandate', 'ErpNoiCertificate']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;

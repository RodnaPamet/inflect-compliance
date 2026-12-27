-- Inflect Business P19: filing scope, tax-year facts, SAF-T mappings, filing
-- packets and the attempts to file them.
--
-- Additive: eleven new tables, one widened CHECK (a SAF-T filing's period may
-- be a year or a range of days), one new trigger on the filing register (a
-- corporate tax or SAF-T filing is handed off and closed only through an
-- attempt) and the register's own guard replaced (a corporate tax or SAF-T
-- filing marked not required may be opened again once it is approved that it
-- is owed, and an authority is live by the day in Sofia, not in UTC). No
-- existing row is read or written.
-- ROLLBACK: forward-fix only. Before use, drop the trigger
-- erp_filing_attempt_decides and the eleven tables, and restore
-- "ErpFilingObligation_shape" from 20261221234000_erp_filing_register and
-- erp_filing_obligation_guard() from 20261223110000_erp_tax_returns.

CREATE TABLE "ErpFilingScope" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "filingService" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "scopeDecision" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "basisCode" TEXT NOT NULL,
    "scopeFactsJson" JSONB NOT NULL,
    "proofRef" TEXT NOT NULL,
    "proofSha256" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "scopeStatus" TEXT NOT NULL,
    "statedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingScope_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpFilingApproverSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "secondApprover" BOOLEAN NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingApproverSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCitYear" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "citFactsJson" JSONB NOT NULL,
    "statedByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpCitYear_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCitEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "entryKind" TEXT NOT NULL,
    "entryCode" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "usedMinor" INTEGER,
    "occurredOn" DATE,
    "proofRef" TEXT NOT NULL,
    "proofSha256" TEXT,
    "citExplanation" TEXT,
    "entryStatus" TEXT NOT NULL,
    "statedByUserId" TEXT NOT NULL,
    "removedByUserId" TEXT,
    "removedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCitEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpSaftProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "saftProfileJson" TEXT NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSaftProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpSaftParty" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "partyKind" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "saftPartyJson" TEXT NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSaftParty_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpSaftMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "mappingKind" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "targetCode" TEXT,
    "detailJson" JSONB,
    "revision" INTEGER NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSaftMapping_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpFilingPacket" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "filingService" TEXT NOT NULL,
    "datasetKind" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "packetStatus" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "contentHash" TEXT,
    "contentJson" JSONB,
    "buildJson" JSONB,
    "findingsJson" JSONB,
    "blockerCount" INTEGER NOT NULL DEFAULT 0,
    "warningCount" INTEGER NOT NULL DEFAULT 0,
    "warningCodes" TEXT[],
    "acceptedWarnings" TEXT[],
    "contributorUserIds" TEXT[],
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "packetHash" TEXT,
    "amendsPacketId" TEXT,
    "amendmentBasis" TEXT,
    "settledOutcome" TEXT,
    "settledAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingPacket_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpFilingPacketPart" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "packetId" TEXT NOT NULL,
    "partKind" TEXT NOT NULL,
    "partNo" INTEGER NOT NULL,
    "partSha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "recordCount" INTEGER NOT NULL,
    "filingPartBase64" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingPacketPart_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpFilingAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "filingId" TEXT NOT NULL,
    "packetId" TEXT NOT NULL,
    "packetHash" TEXT NOT NULL,
    "filingService" TEXT NOT NULL,
    "adapterCode" TEXT NOT NULL,
    "attemptChannel" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "attemptStatus" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "authorityId" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMP(3),
    "dispatchedByUserId" TEXT,
    "incomingNumber" TEXT,
    "receivedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "correctionDueDay" DATE,
    "replacesAttemptId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpFilingAttemptEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "attemptVersion" INTEGER NOT NULL,
    "eventKind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "acquisition" TEXT NOT NULL,
    "incomingNumber" TEXT,
    "signedSha256" TEXT,
    "timestampSha256" TEXT,
    "noticeSha256" TEXT,
    "outcomeCodes" TEXT[],
    "ownerUserId" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFilingAttemptEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpFilingScope_tenantId_bookId_filingService_scopeStatus_idx" ON "ErpFilingScope"("tenantId", "bookId", "filingService", "scopeStatus");
CREATE UNIQUE INDEX "ErpFilingScope_tenantId_commandId_key" ON "ErpFilingScope"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpFilingScope_tenantId_bookId_filingService_revision_key" ON "ErpFilingScope"("tenantId", "bookId", "filingService", "revision");
CREATE INDEX "ErpFilingApproverSetting_tenantId_bookId_idx" ON "ErpFilingApproverSetting"("tenantId", "bookId");
CREATE UNIQUE INDEX "ErpFilingApproverSetting_tenantId_bookId_revision_key" ON "ErpFilingApproverSetting"("tenantId", "bookId", "revision");
CREATE UNIQUE INDEX "ErpCitYear_tenantId_bookId_taxYear_key" ON "ErpCitYear"("tenantId", "bookId", "taxYear");
CREATE INDEX "ErpCitEntry_tenantId_bookId_taxYear_entryKind_idx" ON "ErpCitEntry"("tenantId", "bookId", "taxYear", "entryKind");
CREATE UNIQUE INDEX "ErpCitEntry_tenantId_commandId_key" ON "ErpCitEntry"("tenantId", "commandId");
CREATE INDEX "ErpSaftProfile_tenantId_bookId_idx" ON "ErpSaftProfile"("tenantId", "bookId");
CREATE UNIQUE INDEX "ErpSaftProfile_tenantId_bookId_revision_key" ON "ErpSaftProfile"("tenantId", "bookId", "revision");
CREATE INDEX "ErpSaftParty_tenantId_bookId_partyKind_partyId_idx" ON "ErpSaftParty"("tenantId", "bookId", "partyKind", "partyId");
CREATE UNIQUE INDEX "ErpSaftParty_tenantId_bookId_partyKind_partyId_revision_key" ON "ErpSaftParty"("tenantId", "bookId", "partyKind", "partyId", "revision");
CREATE INDEX "ErpSaftMapping_tenantId_bookId_mappingKind_idx" ON "ErpSaftMapping"("tenantId", "bookId", "mappingKind");
CREATE UNIQUE INDEX "ErpSaftMapping_tenantId_bookId_mappingKind_sourceKey_revisi_key" ON "ErpSaftMapping"("tenantId", "bookId", "mappingKind", "sourceKey", "revision");
CREATE INDEX "ErpFilingPacket_tenantId_bookId_periodLabel_idx" ON "ErpFilingPacket"("tenantId", "bookId", "periodLabel");
CREATE INDEX "ErpFilingPacket_tenantId_amendsPacketId_idx" ON "ErpFilingPacket"("tenantId", "amendsPacketId");
CREATE UNIQUE INDEX "ErpFilingPacket_tenantId_commandId_key" ON "ErpFilingPacket"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpFilingPacket_tenantId_bookId_filingService_periodLabel_r_key" ON "ErpFilingPacket"("tenantId", "bookId", "filingService", "periodLabel", "revision");
CREATE INDEX "ErpFilingPacketPart_tenantId_packetId_idx" ON "ErpFilingPacketPart"("tenantId", "packetId");
CREATE UNIQUE INDEX "ErpFilingPacketPart_packetId_partKind_partNo_key" ON "ErpFilingPacketPart"("packetId", "partKind", "partNo");
CREATE INDEX "ErpFilingAttempt_tenantId_packetId_idx" ON "ErpFilingAttempt"("tenantId", "packetId");
CREATE INDEX "ErpFilingAttempt_tenantId_bookId_attemptStatus_idx" ON "ErpFilingAttempt"("tenantId", "bookId", "attemptStatus");
CREATE INDEX "ErpFilingAttempt_tenantId_authorityId_idx" ON "ErpFilingAttempt"("tenantId", "authorityId");
CREATE INDEX "ErpFilingAttempt_tenantId_replacesAttemptId_idx" ON "ErpFilingAttempt"("tenantId", "replacesAttemptId");
CREATE UNIQUE INDEX "ErpFilingAttempt_tenantId_commandId_key" ON "ErpFilingAttempt"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpFilingAttempt_tenantId_filingId_attemptNo_key" ON "ErpFilingAttempt"("tenantId", "filingId", "attemptNo");
CREATE INDEX "ErpFilingAttemptEvent_tenantId_attemptId_idx" ON "ErpFilingAttemptEvent"("tenantId", "attemptId");
CREATE UNIQUE INDEX "ErpFilingAttemptEvent_tenantId_commandId_key" ON "ErpFilingAttemptEvent"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpFilingAttemptEvent_attemptId_attemptVersion_key" ON "ErpFilingAttemptEvent"("attemptId", "attemptVersion");

ALTER TABLE "ErpFilingScope" ADD CONSTRAINT "ErpFilingScope_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingApproverSetting" ADD CONSTRAINT "ErpFilingApproverSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpCitYear" ADD CONSTRAINT "ErpCitYear_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpCitEntry" ADD CONSTRAINT "ErpCitEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSaftProfile" ADD CONSTRAINT "ErpSaftProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSaftParty" ADD CONSTRAINT "ErpSaftParty_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSaftMapping" ADD CONSTRAINT "ErpSaftMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingPacket" ADD CONSTRAINT "ErpFilingPacket_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingPacketPart" ADD CONSTRAINT "ErpFilingPacketPart_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingPacketPart" ADD CONSTRAINT "ErpFilingPacketPart_packetId_fkey" FOREIGN KEY ("packetId") REFERENCES "ErpFilingPacket"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "ErpFilingAttempt" ADD CONSTRAINT "ErpFilingAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingAttempt" ADD CONSTRAINT "ErpFilingAttempt_packetId_fkey" FOREIGN KEY ("packetId") REFERENCES "ErpFilingPacket"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "ErpFilingAttemptEvent" ADD CONSTRAINT "ErpFilingAttemptEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpFilingAttemptEvent" ADD CONSTRAINT "ErpFilingAttemptEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ErpFilingAttempt"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- One of a kind while it is open.
CREATE UNIQUE INDEX "ErpFilingScope_proposed_key" ON "ErpFilingScope"("tenantId", "bookId", "filingService") WHERE "scopeStatus" = 'PROPOSED';
CREATE UNIQUE INDEX "ErpCitEntry_active_key" ON "ErpCitEntry"("tenantId", "bookId", "taxYear", "entryKind", "entryCode")
    WHERE "entryStatus" = 'ACTIVE' AND "entryKind" <> 'ADJUSTMENT';
CREATE UNIQUE INDEX "ErpFilingPacket_open_key" ON "ErpFilingPacket"("tenantId", "bookId", "filingService", "periodLabel")
    WHERE "packetStatus" IN ('BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED') AND "settledOutcome" IS NULL;
CREATE UNIQUE INDEX "ErpFilingAttempt_open_key" ON "ErpFilingAttempt"("tenantId", "filingId")
    WHERE "attemptStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED');
CREATE UNIQUE INDEX "ErpFilingAttempt_incoming_number_key" ON "ErpFilingAttempt"("tenantId", "incomingNumber") WHERE "incomingNumber" IS NOT NULL;

-- ─── Periods ───────────────────────────────────────────────────────────────
-- The first day of a filing's period label.
CREATE OR REPLACE FUNCTION erp_filing_period_start(label text) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN label ~ '^[0-9]{4}$' THEN (label || '-01-01')::date
                WHEN label ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN (label || '-01')::date
                ELSE left(label, 10)::date END;
$$;

ALTER TABLE "ErpFilingObligation" DROP CONSTRAINT "ErpFilingObligation_shape";
ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_shape"
    CHECK ((("service" = 'CIT_ANNUAL_RETURN' AND "periodLabel" ~ '^[0-9]{4}$')
         OR ("service" = 'SAF_T' AND "periodLabel" ~ '^([0-9]{4}|[0-9]{4}-(0[1-9]|1[0-2])|[0-9]{4}-[0-9]{2}-[0-9]{2}[.][.][0-9]{4}-[0-9]{2}-[0-9]{2})$')
         OR ("service" NOT IN ('CIT_ANNUAL_RETURN', 'SAF_T') AND "periodLabel" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'))
       AND ("status" NOT IN ('HANDED_OFF', 'FILED')
            OR ("authorityId" IS NOT NULL AND "handedOffAt" IS NOT NULL AND "handedOffByUserId" IS NOT NULL))
       AND (("status" = 'FILED') = ("filingReference" IS NOT NULL AND "filedOn" IS NOT NULL))
       AND "version" >= 1);

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpFilingScope" ADD CONSTRAINT "ErpFilingScope_shape" CHECK (
    "filingService" IN ('CIT_ANNUAL_RETURN', 'SAF_T') AND "scopeDecision" IN ('IN_SCOPE', 'OUT_OF_SCOPE')
    AND "scopeStatus" IN ('PROPOSED', 'APPROVED', 'DECLINED') AND "revision" >= 1 AND "version" >= 1
    AND ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
    AND "proofSha256" ~ '^[0-9a-f]{64}$' AND "rulesetHash" ~ '^[0-9a-f]{64}$'
    AND (("scopeStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL)) AND (("decidedByUserId" IS NULL) = ("decidedAt" IS NULL))
    AND ("approvedAlone" = ("scopeStatus" = 'APPROVED' AND "decidedByUserId" = "statedByUserId"))
);
ALTER TABLE "ErpFilingApproverSetting" ADD CONSTRAINT "ErpFilingApproverSetting_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpCitYear" ADD CONSTRAINT "ErpCitYear_shape" CHECK ("taxYear" BETWEEN 2000 AND 2199 AND "version" >= 1);
ALTER TABLE "ErpCitEntry" ADD CONSTRAINT "ErpCitEntry_shape" CHECK (
    "taxYear" BETWEEN 2000 AND 2199 AND "version" >= 1 AND ("amountMinor" > 0 OR ("amountMinor" = 0 AND "entryKind" = 'ADJUSTMENT' AND "entryCode" = '1500'))
    AND "entryStatus" IN ('ACTIVE', 'REMOVED') AND (("entryStatus" = 'REMOVED') = ("removedByUserId" IS NOT NULL AND "removedAt" IS NOT NULL))
    AND ("proofSha256" IS NULL OR "proofSha256" ~ '^[0-9a-f]{64}$')
    AND (("entryKind" = 'ADJUSTMENT' AND "entryCode" ~ '^[0-9]{4,5}$' AND "usedMinor" IS NULL AND "occurredOn" IS NULL AND "citExplanation" IS NOT NULL)
      OR ("entryKind" = 'LOSS' AND "entryCode" ~ '^[0-9]{4}$' AND "entryCode"::int < "taxYear" AND "usedMinor" IS NOT NULL AND "usedMinor" BETWEEN 0 AND "amountMinor" AND "occurredOn" IS NULL)
      OR ("entryKind" = 'ADVANCE' AND "entryCode" ~ '^(0[1-9]|1[0-2])$' AND "usedMinor" IS NULL AND "occurredOn" IS NOT NULL))
);
ALTER TABLE "ErpSaftProfile" ADD CONSTRAINT "ErpSaftProfile_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpSaftParty" ADD CONSTRAINT "ErpSaftParty_shape" CHECK ("revision" >= 1 AND "partyKind" IN ('CUSTOMER', 'SUPPLIER'));
ALTER TABLE "ErpSaftMapping" ADD CONSTRAINT "ErpSaftMapping_shape" CHECK (
    "revision" >= 1 AND "mappingKind" IN ('ACCOUNT', 'UNIT', 'VAT_TREATMENT', 'ITEM_COMMODITY', 'ASSET_CATEGORY')
    AND ("targetCode" IS NOT NULL OR "detailJson" IS NULL)
);
ALTER TABLE "ErpFilingPacket" ADD CONSTRAINT "ErpFilingPacket_shape" CHECK (
    (("filingService" = 'CIT_ANNUAL_RETURN' AND "datasetKind" = 'ANNUAL_RETURN' AND "periodLabel" ~ '^[0-9]{4}$')
      OR ("filingService" = 'SAF_T' AND (("datasetKind" = 'MONTHLY' AND "periodLabel" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
        OR ("datasetKind" = 'ANNUAL' AND "periodLabel" ~ '^[0-9]{4}$')
        OR ("datasetKind" = 'ON_DEMAND' AND "periodLabel" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[.][.][0-9]{4}-[0-9]{2}-[0-9]{2}$'))))
    AND "revision" >= 1 AND "version" >= 1 AND "blockerCount" >= 0 AND "warningCount" >= 0
    AND "packetStatus" IN ('BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'WITHDRAWN', 'INVALIDATED')
    AND "rulesetHash" ~ '^[0-9a-f]{64}$' AND "sourceHash" ~ '^[0-9a-f]{64}$'
    AND ("contentHash" IS NULL OR "contentHash" ~ '^[0-9a-f]{64}$')
    AND ("packetStatus" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED')
         OR ("contentHash" IS NOT NULL AND "contentJson" IS NOT NULL AND "findingsJson" IS NOT NULL AND "buildJson" IS NULL))
    AND "preparedByUserId" = ANY ("contributorUserIds")
    AND (("submittedByUserId" IS NULL) = ("submittedAt" IS NULL))
    AND ("packetStatus" NOT IN ('PENDING_APPROVAL', 'APPROVED') OR ("submittedByUserId" IS NOT NULL AND "blockerCount" = 0))
    AND (("approvedByUserId" IS NULL) = ("approvedAt" IS NULL)) AND (("approvedByUserId" IS NULL) = ("packetHash" IS NULL))
    AND ("packetHash" IS NULL OR "packetHash" ~ '^[0-9a-f]{64}$')
    AND ("packetStatus" <> 'APPROVED' OR ("approvedByUserId" IS NOT NULL AND "acceptedWarnings" = "warningCodes"))
    AND ("approvedAlone" = ("approvedByUserId" IS NOT NULL AND ("approvedByUserId" = "submittedByUserId" OR "approvedByUserId" = ANY ("contributorUserIds"))))
    AND (("settledOutcome" IS NULL) = ("settledAt" IS NULL)) AND ("settledOutcome" IS NULL OR ("settledOutcome" IN ('ACCEPTED', 'REJECTED') AND "packetStatus" = 'APPROVED'))
    AND (("packetStatus" IN ('WITHDRAWN', 'INVALIDATED')) = ("closedCode" IS NOT NULL AND "closedAt" IS NOT NULL))
    AND (("amendsPacketId" IS NULL) = ("amendmentBasis" IS NULL))
    AND ("amendmentBasis" IS NULL OR "amendmentBasis" IN ('REPLACE_BEFORE_DEADLINE', 'STATUTORY_CORRECTION', 'WRITTEN_NOTICE', 'REJECTED_BY_AUTHORITY'))
);
ALTER TABLE "ErpFilingPacketPart" ADD CONSTRAINT "ErpFilingPacketPart_shape" CHECK (
    "partKind" IN ('SAFT_XML', 'CIT_SCHEDULE', 'CIT_SCHEDULE_CSV') AND "partNo" >= 1 AND "partSha256" ~ '^[0-9a-f]{64}$'
    AND "byteLength" >= 0 AND "recordCount" >= 0
);
ALTER TABLE "ErpFilingAttempt" ADD CONSTRAINT "ErpFilingAttempt_shape" CHECK (
    "filingService" IN ('CIT_ANNUAL_RETURN', 'SAF_T') AND "attemptChannel" IN ('PORTAL_HANDOFF', 'APPROVED_API')
    AND "attemptStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED', 'ACCEPTED', 'REJECTED', 'NOT_SENT')
    AND "attemptNo" >= 1 AND "version" >= 1 AND "packetHash" ~ '^[0-9a-f]{64}$'
    AND (("dispatchedAt" IS NULL) = ("dispatchedByUserId" IS NULL))
    AND ("attemptStatus" IN ('READY', 'NOT_SENT') OR "dispatchedAt" IS NOT NULL)
    AND ("attemptStatus" <> 'READY' OR "dispatchedAt" IS NULL)
    AND (("incomingNumber" IS NULL) = ("receivedAt" IS NULL))
    AND ("attemptStatus" NOT IN ('RECEIVED', 'ACCEPTED') OR "incomingNumber" IS NOT NULL)
    AND ("attemptStatus" <> 'NOT_SENT' OR "incomingNumber" IS NULL)
    AND (("attemptStatus" IN ('ACCEPTED', 'REJECTED', 'NOT_SENT')) = ("settledAt" IS NOT NULL))
    AND ("correctionDueDay" IS NULL OR "attemptStatus" = 'REJECTED')
    AND (("attemptNo" = 1) = ("replacesAttemptId" IS NULL))
);
ALTER TABLE "ErpFilingAttemptEvent" ADD CONSTRAINT "ErpFilingAttemptEvent_shape" CHECK (
    "attemptVersion" >= 1 AND "acquisition" IN ('INFLECT', 'PORTAL', 'EMAIL_NOTICE', 'PAPER')
    AND ("signedSha256" IS NULL OR "signedSha256" ~ '^[0-9a-f]{64}$')
    AND ("timestampSha256" IS NULL OR "timestampSha256" ~ '^[0-9a-f]{64}$')
    AND ("noticeSha256" IS NULL OR "noticeSha256" ~ '^[0-9a-f]{64}$')
    AND (("eventKind" = 'PREPARED' AND "fromStatus" IS NULL AND "toStatus" = 'READY')
      OR ("eventKind" = 'HANDED_OFF' AND "fromStatus" IS NOT NULL AND "fromStatus" = 'READY' AND "toStatus" = 'DISPATCHING')
      OR ("eventKind" = 'SIGNING_REFUSED' AND "fromStatus" IS NOT NULL AND "fromStatus" IN ('READY', 'DISPATCHING') AND "toStatus" = 'NOT_SENT' AND cardinality("outcomeCodes") = 1
          AND ("fromStatus" = 'READY' OR ("noticeSha256" IS NOT NULL AND "acquisition" <> 'INFLECT')))
      OR ("eventKind" = 'NOT_SENT' AND "fromStatus" IS NOT NULL AND "fromStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN') AND "toStatus" = 'NOT_SENT' AND cardinality("outcomeCodes") = 1)
      OR ("eventKind" = 'UNCERTAIN' AND "fromStatus" IS NOT NULL AND "fromStatus" = 'DISPATCHING' AND "toStatus" = 'UNKNOWN' AND cardinality("outcomeCodes") = 1)
      OR ("eventKind" = 'RECEIPT' AND "fromStatus" IS NOT NULL AND "fromStatus" IN ('DISPATCHING', 'UNKNOWN') AND "toStatus" = 'RECEIVED' AND "incomingNumber" IS NOT NULL AND "acquisition" <> 'INFLECT')
      OR ("eventKind" = 'RECEIPT_WITHDRAWN' AND "fromStatus" IS NOT NULL AND "fromStatus" = 'RECEIVED' AND "toStatus" = 'UNKNOWN' AND "incomingNumber" IS NOT NULL AND "noticeSha256" IS NOT NULL AND "acquisition" <> 'INFLECT' AND cardinality("outcomeCodes") = 1)
      OR ("eventKind" = 'ACCEPTED' AND "fromStatus" IS NOT NULL AND "fromStatus" = 'RECEIVED' AND "toStatus" = 'ACCEPTED' AND "noticeSha256" IS NOT NULL AND "acquisition" <> 'INFLECT' AND cardinality("outcomeCodes") = 0)
      OR ("eventKind" = 'REJECTED' AND "fromStatus" IS NOT NULL AND "fromStatus" IN ('DISPATCHING', 'UNKNOWN', 'RECEIVED') AND "toStatus" = 'REJECTED' AND "noticeSha256" IS NOT NULL AND "acquisition" <> 'INFLECT' AND cardinality("outcomeCodes") BETWEEN 1 AND 50)
      OR ("eventKind" = 'OWNER_CHANGED' AND "fromStatus" IS NOT NULL AND "fromStatus" = "toStatus" AND "fromStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED')))
);

-- ─── Written once ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_filing_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_FILING_WRITTEN_ONCE: % rows are written once', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_filing_written_once BEFORE UPDATE ON "ErpFilingApproverSetting" FOR EACH ROW EXECUTE FUNCTION erp_filing_written_once();
CREATE TRIGGER erp_filing_written_once BEFORE UPDATE ON "ErpSaftMapping" FOR EACH ROW EXECUTE FUNCTION erp_filing_written_once();
CREATE TRIGGER erp_filing_written_once BEFORE UPDATE ON "ErpFilingAttemptEvent" FOR EACH ROW EXECUTE FUNCTION erp_filing_written_once();

-- The encrypted tables admit one change: a key rotation re-wrapping the named
-- column's ciphertext, with every other column as it was.
CREATE OR REPLACE FUNCTION erp_filing_rewrap_only() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    col text := TG_ARGV[0];
    was text := to_jsonb(OLD) ->> col;
    now_is text := to_jsonb(NEW) ->> col;
BEGIN
    IF to_jsonb(NEW) - col = to_jsonb(OLD) - col AND (was IS NOT DISTINCT FROM now_is OR (was ~ '^v[12]:' AND (now_is ~ '^v2:' OR (was ~ '^v1:' AND now_is ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_FILING_WRITTEN_ONCE: % rows are written once', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_filing_rewrap_only BEFORE UPDATE ON "ErpSaftProfile" FOR EACH ROW EXECUTE FUNCTION erp_filing_rewrap_only('saftProfileJson');
CREATE TRIGGER erp_filing_rewrap_only BEFORE UPDATE ON "ErpSaftParty" FOR EACH ROW EXECUTE FUNCTION erp_filing_rewrap_only('saftPartyJson');
CREATE TRIGGER erp_filing_rewrap_only BEFORE UPDATE ON "ErpFilingPacketPart" FOR EACH ROW EXECUTE FUNCTION erp_filing_rewrap_only('filingPartBase64');

CREATE OR REPLACE FUNCTION erp_filing_part_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpFilingPacket" p WHERE p."id" = NEW."packetId" AND p."tenantId" = NEW."tenantId" AND p."packetStatus" = 'BUILDING'
                      AND (p."filingService" = 'SAF_T') = (NEW."partKind" = 'SAFT_XML')) THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: a part belongs to its own packet while it is being written';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_part_guard BEFORE INSERT ON "ErpFilingPacketPart" FOR EACH ROW EXECUTE FUNCTION erp_filing_part_guard();

-- ─── One person or two ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_filing_one_person_allowed(tenant text, book text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT NOT a."secondApprover" FROM "ErpFilingApproverSetting" a
                      WHERE a."tenantId" = tenant AND a."bookId" = book ORDER BY a."revision" DESC LIMIT 1), false);
$$;

-- ─── Scope decisions ───────────────────────────────────────────────────────
-- Whether the newest review of exactly these rules approved them.
CREATE OR REPLACE FUNCTION erp_filing_rules_approved(tenant text, book text, rules_version text, rules_hash text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT coalesce((SELECT r."reviewOutcome" = 'APPROVED' FROM "ErpTaxRulesetReview" r
        WHERE r."tenantId" = tenant AND r."bookId" = book AND r."rulesetVersion" = rules_version AND r."rulesetHash" = rules_hash
        ORDER BY r."createdAt" DESC, r."id" DESC LIMIT 1), false);
$$;

CREATE OR REPLACE FUNCTION erp_filing_scope_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['scopeStatus', 'decidedByUserId', 'decidedAt', 'approvedAlone', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."scopeStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_FILING_SCOPE_FIXED: a scope decision starts as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."scopeStatus" <> 'PROPOSED' OR NEW."scopeStatus" = 'PROPOSED' OR NEW."version" <> OLD."version" + 1
       OR to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_FILING_SCOPE_FIXED: a scope decision is decided once and never rewritten';
    END IF;
    IF NEW."approvedAlone" AND NOT erp_filing_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
        RAISE EXCEPTION 'ERP_FILING_SELF_APPROVAL: this book needs a second person';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_scope_guard BEFORE INSERT OR UPDATE ON "ErpFilingScope" FOR EACH ROW EXECUTE FUNCTION erp_filing_scope_guard();

-- What the approved decisions say about a period; null while nobody decided.
CREATE OR REPLACE FUNCTION erp_filing_scope_of(tenant text, book text, service text, label text) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT s."scopeDecision" FROM "ErpFilingScope" s
     WHERE s."tenantId" = tenant AND s."bookId" = book AND s."filingService" = service AND s."scopeStatus" = 'APPROVED'
       AND s."effectiveFrom" <= erp_filing_period_start(label) AND (s."effectiveTo" IS NULL OR s."effectiveTo" >= erp_filing_period_start(label))
     ORDER BY s."revision" DESC LIMIT 1;
$$;

-- ─── Tax-year entries ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_cit_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['entryStatus', 'removedByUserId', 'removedAt', 'version', 'citExplanation'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."entryStatus" <> 'ACTIVE' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_CIT_ENTRY_FIXED: a stated figure starts active';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving
       OR NOT (NEW."citExplanation" IS NOT DISTINCT FROM OLD."citExplanation" OR (OLD."citExplanation" ~ '^v[12]:' AND (NEW."citExplanation" ~ '^v2:' OR (OLD."citExplanation" ~ '^v1:' AND NEW."citExplanation" ~ '^v1:'))))
       OR (NEW."citExplanation" IS DISTINCT FROM OLD."citExplanation" AND NEW."version" <> OLD."version")
       OR (NEW."citExplanation" IS NOT DISTINCT FROM OLD."citExplanation"
           AND NOT (OLD."entryStatus" = 'ACTIVE' AND NEW."entryStatus" = 'REMOVED' AND NEW."version" = OLD."version" + 1)) THEN
        RAISE EXCEPTION 'ERP_CIT_ENTRY_FIXED: a stated figure is only removed, and another added';
    END IF;
    IF NEW."version" = OLD."version" AND (NEW."entryStatus" <> OLD."entryStatus" OR NEW."removedByUserId" IS DISTINCT FROM OLD."removedByUserId" OR NEW."removedAt" IS DISTINCT FROM OLD."removedAt") THEN
        RAISE EXCEPTION 'ERP_CIT_ENTRY_FIXED: a stated figure is only removed, and another added';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cit_entry_guard BEFORE INSERT OR UPDATE ON "ErpCitEntry" FOR EACH ROW EXECUTE FUNCTION erp_cit_entry_guard();

-- ─── Packets ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_filing_packet_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    content text[] := ARRAY['contentHash', 'contentJson', 'buildJson', 'findingsJson', 'blockerCount', 'warningCount', 'warningCodes', 'contributorUserIds'];
    moving text[] := ARRAY['packetStatus', 'submittedByUserId', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'packetHash', 'acceptedWarnings',
                           'settledOutcome', 'settledAt', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."packetStatus" <> 'BUILDING' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: a packet starts by being written';
        END IF;
        IF erp_filing_scope_of(NEW."tenantId", NEW."bookId", NEW."filingService", NEW."periodLabel") IS DISTINCT FROM 'IN_SCOPE' THEN
            RAISE EXCEPTION 'ERP_FILING_NOT_IN_SCOPE: nobody approved that this filing is owed for the period';
        END IF;
        IF NEW."amendsPacketId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpFilingPacket" o WHERE o."id" = NEW."amendsPacketId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId"
               AND o."filingService" = NEW."filingService" AND o."periodLabel" = NEW."periodLabel" AND o."settledOutcome" IS NOT NULL
               AND (o."settledOutcome" = 'REJECTED') = (NEW."amendmentBasis" = 'REJECTED_BY_AUTHORITY')) THEN
            RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: a correction names a settled packet of its own period';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."packetStatus" = 'BUILDING' THEN
        moving := moving || content;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: what a packet says is frozen';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: versions move by one';
    END IF;
    IF NOT ((OLD."packetStatus" = 'BUILDING' AND NEW."packetStatus" IN ('BUILDING', 'DRAFT', 'WITHDRAWN', 'INVALIDATED'))
         OR (OLD."packetStatus" = 'DRAFT' AND NEW."packetStatus" IN ('PENDING_APPROVAL', 'WITHDRAWN', 'INVALIDATED'))
         OR (OLD."packetStatus" = 'PENDING_APPROVAL' AND NEW."packetStatus" IN ('APPROVED', 'WITHDRAWN', 'INVALIDATED'))
         OR (OLD."packetStatus" = 'APPROVED' AND OLD."settledOutcome" IS NULL AND NEW."packetStatus" = 'WITHDRAWN')
         OR (OLD."packetStatus" = 'APPROVED' AND OLD."settledOutcome" IS NULL AND NEW."packetStatus" = 'APPROVED' AND NEW."settledOutcome" IS NOT NULL)) THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: a packet moves only forward';
    END IF;
    IF OLD."submittedAt" IS NOT NULL AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt" OR NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId"
            OR NEW."packetHash" IS DISTINCT FROM OLD."packetHash" OR NEW."acceptedWarnings" IS DISTINCT FROM OLD."acceptedWarnings") THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."packetStatus" = 'APPROVED' AND OLD."packetStatus" <> 'APPROVED' THEN
        IF NOT erp_filing_rules_approved(NEW."tenantId", NEW."bookId", NEW."rulesetVersion", NEW."rulesetHash") THEN
            RAISE EXCEPTION 'ERP_TAX_RULESET_NOT_APPROVED: an accountant approves these rules first';
        END IF;
        IF NEW."approvedAlone" AND NOT erp_filing_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_FILING_SELF_APPROVAL: this book needs a second person';
        END IF;
    END IF;
    IF NEW."settledOutcome" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpFilingAttempt" t WHERE t."packetId" = NEW."id" AND t."tenantId" = NEW."tenantId" AND t."attemptStatus" = NEW."settledOutcome") THEN
        RAISE EXCEPTION 'ERP_FILING_PACKET_FIXED: the authority''s decision is recorded on the attempt first';
    END IF;
    IF NEW."packetStatus" = 'WITHDRAWN' AND EXISTS (
        SELECT 1 FROM "ErpFilingAttempt" t WHERE t."packetId" = NEW."id" AND t."attemptStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED')) THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_OPEN: an attempt with this packet is not settled';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_packet_guard BEFORE INSERT OR UPDATE ON "ErpFilingPacket" FOR EACH ROW EXECUTE FUNCTION erp_filing_packet_guard();

-- ─── Attempts ──────────────────────────────────────────────────────────────
-- A step is written to the history first, in the attempt's own version and
-- from where the attempt stands; the attempt then moves to what it says.
CREATE OR REPLACE FUNCTION erp_filing_attempt_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    t RECORD;
BEGIN
    SELECT "tenantId", "attemptStatus", "version" INTO t FROM "ErpFilingAttempt" WHERE "id" = NEW."attemptId" FOR UPDATE;
    IF NOT FOUND OR t."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: the attempt is not this workspace''s';
    END IF;
    IF NEW."eventKind" = 'PREPARED' THEN
        IF t."version" <> 1 OR NEW."attemptVersion" <> 1 OR t."attemptStatus" <> 'READY' THEN
            RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: an attempt is prepared once';
        END IF;
    ELSIF NEW."attemptVersion" <> t."version" + 1 OR NEW."fromStatus" IS DISTINCT FROM t."attemptStatus" THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: this step does not follow where the attempt stands';
    END IF;
    -- A signed file that went out was signed: nobody can say afterwards that signing was refused.
    IF NEW."eventKind" = 'SIGNING_REFUSED' AND EXISTS (
        SELECT 1 FROM "ErpFilingAttemptEvent" h WHERE h."attemptId" = NEW."attemptId" AND h."eventKind" = 'HANDED_OFF' AND h."signedSha256" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_FILING_SIGNED_FILE_RECORDED: the handoff names a signed file';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_attempt_event_guard BEFORE INSERT ON "ErpFilingAttemptEvent" FOR EACH ROW EXECUTE FUNCTION erp_filing_attempt_event_guard();

CREATE OR REPLACE FUNCTION erp_filing_attempt_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['attemptStatus', 'ownerUserId', 'dispatchedAt', 'dispatchedByUserId', 'incomingNumber', 'receivedAt', 'settledAt', 'correctionDueDay', 'version'];
    p RECORD;
    f RECORD;
    e RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."attemptStatus" <> 'READY' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: an attempt starts ready';
        END IF;
        SELECT "tenantId", "bookId", "filingService", "periodLabel", "packetStatus", "packetHash", "settledOutcome", "amendmentBasis", "rulesetVersion", "rulesetHash" INTO p FROM "ErpFilingPacket" WHERE "id" = NEW."packetId";
        SELECT "tenantId", "bookId", "service"::text AS service, "periodLabel", "status"::text AS status INTO f FROM "ErpFilingObligation" WHERE "id" = NEW."filingId";
        IF p."tenantId" IS DISTINCT FROM NEW."tenantId" OR p."bookId" IS DISTINCT FROM NEW."bookId" OR p."filingService" IS DISTINCT FROM NEW."filingService"
           OR p."packetStatus" IS DISTINCT FROM 'APPROVED' OR p."settledOutcome" IS NOT NULL OR p."packetHash" IS DISTINCT FROM NEW."packetHash"
           OR f."tenantId" IS DISTINCT FROM NEW."tenantId" OR f."bookId" IS DISTINCT FROM NEW."bookId" OR f.service IS DISTINCT FROM NEW."filingService"
           OR f."periodLabel" IS DISTINCT FROM p."periodLabel" OR f.status = 'NOT_REQUIRED' THEN
            RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: an attempt files an approved packet of its own filing';
        END IF;
        IF p."amendmentBasis" IS NOT DISTINCT FROM 'WRITTEN_NOTICE' THEN
            RAISE EXCEPTION 'ERP_FILING_WRITTEN_NOTICE_NEEDED: this correction is told to the authority in writing';
        END IF;
        IF NOT erp_filing_rules_approved(NEW."tenantId", NEW."bookId", p."rulesetVersion", p."rulesetHash") THEN
            RAISE EXCEPTION 'ERP_TAX_RULESET_NOT_APPROVED: an accountant approves these rules first';
        END IF;
        IF NEW."replacesAttemptId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpFilingAttempt" o WHERE o."id" = NEW."replacesAttemptId" AND o."tenantId" = NEW."tenantId" AND o."filingId" = NEW."filingId"
               AND o."attemptNo" = NEW."attemptNo" - 1 AND o."attemptStatus" IN ('ACCEPTED', 'REJECTED', 'NOT_SENT')) THEN
            RAISE EXCEPTION 'ERP_FILING_ATTEMPT_OPEN: the attempt before this one is not settled';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: what an attempt files never changes, and versions move by one';
    END IF;
    IF OLD."attemptStatus" IN ('ACCEPTED', 'REJECTED', 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: a settled attempt is final';
    END IF;
    SELECT "eventKind", "fromStatus", "toStatus", "incomingNumber", "ownerUserId" INTO e FROM "ErpFilingAttemptEvent"
     WHERE "attemptId" = NEW."id" AND "attemptVersion" = NEW."version";
    -- One way back: a receipt recorded by mistake is taken off the attempt, whole, and its number stays in the history.
    IF OLD."dispatchedAt" IS NOT NULL AND (NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" OR NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId")
       OR OLD."receivedAt" IS NOT NULL AND (NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt" OR NEW."incomingNumber" IS DISTINCT FROM OLD."incomingNumber")
          AND NOT (OLD."attemptStatus" = 'RECEIVED' AND NEW."attemptStatus" = 'UNKNOWN' AND NEW."receivedAt" IS NULL AND NEW."incomingNumber" IS NULL
                   AND e."eventKind" IS NOT DISTINCT FROM 'RECEIPT_WITHDRAWN' AND e."incomingNumber" IS NOT DISTINCT FROM OLD."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."attemptStatus" = 'DISPATCHING' AND OLD."attemptStatus" <> 'DISPATCHING' THEN
        SELECT "rulesetVersion", "rulesetHash" INTO p FROM "ErpFilingPacket" WHERE "id" = NEW."packetId";
        IF NOT erp_filing_rules_approved(NEW."tenantId", NEW."bookId", p."rulesetVersion", p."rulesetHash") THEN
            RAISE EXCEPTION 'ERP_TAX_RULESET_NOT_APPROVED: an accountant approves these rules first';
        END IF;
    END IF;
    IF e."eventKind" IS NULL OR e."fromStatus" IS DISTINCT FROM OLD."attemptStatus" OR e."toStatus" IS DISTINCT FROM NEW."attemptStatus"
       OR e."ownerUserId" IS DISTINCT FROM NEW."ownerUserId"
       OR (OLD."attemptStatus" = 'RECEIVED' AND NEW."attemptStatus" = 'UNKNOWN' AND NEW."incomingNumber" IS NOT NULL)
       OR (NEW."attemptStatus" = 'RECEIVED' AND OLD."attemptStatus" <> 'RECEIVED' AND e."incomingNumber" IS DISTINCT FROM NEW."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_FILING_ATTEMPT_FIXED: a step is written to the history first';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_attempt_guard BEFORE INSERT OR UPDATE ON "ErpFilingAttempt" FOR EACH ROW EXECUTE FUNCTION erp_filing_attempt_guard();

-- НАП's own day, for every guard that reads an authority. 20261225130000
-- defines it too, word for word, so the two may be applied in either order.
CREATE OR REPLACE FUNCTION erp_nap_today() RETURNS date
LANGUAGE sql STABLE AS $$
    SELECT (now() AT TIME ZONE 'Europe/Sofia')::date;
$$;

-- ─── The register follows the attempts ─────────────────────────────────────
-- The register's guard of P14 and P17, whole, with two changes: a corporate
-- tax or SAF-T filing marked "not required" may be opened again, and an
-- authority is live by the day in Sofia, the day it was given for.
CREATE OR REPLACE FUNCTION erp_filing_obligation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    a RECORD;
    book_taxpayer text;
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
       OR NEW."service" IS DISTINCT FROM OLD."service"
       OR NEW."periodLabel" IS DISTINCT FROM OLD."periodLabel"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a filing''s book, service and period never change';
    END IF;
    -- "Not required" is taken back only for a filing whose scope is decided here; erp_filing_attempt_decides asks that decision.
    IF OLD."status" = 'FILED' OR (OLD."status" = 'NOT_REQUIRED' AND NOT (NEW."status" = 'OPEN' AND NEW."service" IN ('CIT_ANNUAL_RETURN', 'SAF_T'))) THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a settled filing is final';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('HANDED_OFF', 'NOT_REQUIRED'))
             OR (OLD."status" = 'HANDED_OFF' AND NEW."status" = 'FILED')
             OR (OLD."status" = 'NOT_REQUIRED' AND NEW."status" = 'OPEN')) THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a filing moves only forward';
    END IF;
    IF OLD."status" = 'HANDED_OFF' AND (NEW."authorityId" IS DISTINCT FROM OLD."authorityId"
       OR NEW."handedOffAt" IS DISTINCT FROM OLD."handedOffAt"
       OR NEW."handedOffByUserId" IS DISTINCT FROM OLD."handedOffByUserId") THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a handoff is never rewritten';
    END IF;
    IF NEW."status" = 'HANDED_OFF' AND OLD."status" = 'OPEN' THEN
        SELECT "status", "validFrom", "validTo", "services", "taxpayerId" INTO a
          FROM "ErpNapAuthority" WHERE "id" = NEW."authorityId" AND "tenantId" = NEW."tenantId";
        SELECT "taxpayerId" INTO book_taxpayer FROM "ErpBook" WHERE "id" = NEW."bookId";
        IF NOT FOUND OR a."status" IS DISTINCT FROM 'ACTIVE'
           OR erp_nap_today() < a."validFrom" OR erp_nap_today() > a."validTo"
           OR NOT (NEW."service" = ANY (a."services"))
           OR a."taxpayerId" IS DISTINCT FROM book_taxpayer THEN
            RAISE EXCEPTION 'ERP_NAP_AUTHORITY_NOT_LIVE: a handoff needs an active authority for this service and taxpayer';
        END IF;
    END IF;
    IF NEW."status" = 'FILED' AND OLD."status" <> 'FILED' AND NEW."service" IN ('VAT_RETURN', 'VIES_RETURN') AND NOT EXISTS (
        SELECT 1 FROM "ErpTaxPackage" p
         WHERE p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."taxService" = NEW."service"::text AND p."periodCode" = NEW."periodLabel"
           AND p."packageStatus" = 'ACCEPTED' AND p."incomingNumber" = NEW."filingReference") THEN
        RAISE EXCEPTION 'ERP_FILING_NEEDS_PROCESSING_DECISION: an incoming number is not an acceptance';
    END IF;
    RETURN NEW;
END;
$$;

-- Beside it: what an attempt and an approved scope decide.
CREATE OR REPLACE FUNCTION erp_filing_attempt_decides() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."service" NOT IN ('CIT_ANNUAL_RETURN', 'SAF_T') OR NEW."status" IS NOT DISTINCT FROM OLD."status" THEN
        RETURN NEW;
    END IF;
    IF NEW."status" = 'NOT_REQUIRED'
       AND erp_filing_scope_of(NEW."tenantId", NEW."bookId", NEW."service"::text, NEW."periodLabel") IS DISTINCT FROM 'OUT_OF_SCOPE' THEN
        RAISE EXCEPTION 'ERP_FILING_SCOPE_NOT_APPROVED: nobody approved that this filing is not owed for the period';
    END IF;
    IF NEW."status" = 'OPEN'
       AND erp_filing_scope_of(NEW."tenantId", NEW."bookId", NEW."service"::text, NEW."periodLabel") IS DISTINCT FROM 'IN_SCOPE' THEN
        RAISE EXCEPTION 'ERP_FILING_SCOPE_NOT_APPROVED: nobody approved that this filing is owed for the period';
    END IF;
    IF NEW."status" = 'HANDED_OFF' AND NOT EXISTS (
        SELECT 1 FROM "ErpFilingAttempt" t WHERE t."tenantId" = NEW."tenantId" AND t."filingId" = NEW."id" AND t."attemptStatus" = 'DISPATCHING' AND t."authorityId" = NEW."authorityId") THEN
        RAISE EXCEPTION 'ERP_FILING_NEEDS_ATTEMPT: this filing is handed off by an attempt';
    END IF;
    IF NEW."status" = 'FILED' AND NOT EXISTS (
        SELECT 1 FROM "ErpFilingAttempt" t WHERE t."tenantId" = NEW."tenantId" AND t."filingId" = NEW."id" AND t."attemptStatus" = 'ACCEPTED' AND t."incomingNumber" = NEW."filingReference") THEN
        RAISE EXCEPTION 'ERP_FILING_NEEDS_PROCESSING_DECISION: an incoming number is not an acceptance';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_attempt_decides BEFORE UPDATE ON "ErpFilingObligation" FOR EACH ROW EXECUTE FUNCTION erp_filing_attempt_decides();

-- ─── Privileges ────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpFilingScope", "ErpFilingApproverSetting", "ErpCitYear", "ErpCitEntry", "ErpSaftProfile", "ErpSaftParty", "ErpSaftMapping", "ErpFilingPacket", "ErpFilingPacketPart", "ErpFilingAttempt", "ErpFilingAttemptEvent" TO app_user;
        REVOKE DELETE ON "ErpFilingScope", "ErpFilingApproverSetting", "ErpCitYear", "ErpCitEntry", "ErpSaftProfile", "ErpSaftParty", "ErpSaftMapping", "ErpFilingPacket", "ErpFilingPacketPart", "ErpFilingAttempt", "ErpFilingAttemptEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpFilingScope', 'ErpFilingApproverSetting', 'ErpCitYear', 'ErpCitEntry', 'ErpSaftProfile', 'ErpSaftParty', 'ErpSaftMapping', 'ErpFilingPacket', 'ErpFilingPacketPart', 'ErpFilingAttempt', 'ErpFilingAttemptEvent']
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

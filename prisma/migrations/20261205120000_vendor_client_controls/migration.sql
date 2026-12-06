-- ISA 402 client-side controls (#6017, Track 3).
--
-- A vendor's SOC 1 or SOC 2 report lists the controls the CLIENT must operate for
-- the vendor's own controls to work (complementary user entity controls). One row
-- per such control, optionally linked to the tenant's own control that meets it
-- and to the vendor document (the report) that names it.
--
-- Purely additive: a new table, no change to an existing column. A previous image
-- never reads it, so rolling the application back leaves the table unused.
--
-- The vendor FK cascades (the rows are the vendor's). The document and control
-- FKs are column-scoped SET NULL, as `AuditEvidenceRequest.controlId`: deleting
-- the report or the control keeps the row and leaves it unlinked. Prisma cannot
-- express that, so `prisma/fresh-db-schema-drift.expected.sql` signs off the
-- difference. All three are composite with `tenantId`, so a cross-tenant link is
-- unrepresentable rather than merely forbidden in code.

-- CreateTable
CREATE TABLE "VendorClientControl" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "documentId" TEXT,
    "controlId" TEXT,
    "reference" TEXT,
    "description" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorClientControl_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VendorClientControl_tenantId_vendorId_createdAt_idx" ON "VendorClientControl"("tenantId", "vendorId", "createdAt");

-- CreateIndex
CREATE INDEX "VendorClientControl_tenantId_controlId_idx" ON "VendorClientControl"("tenantId", "controlId");

-- CreateIndex
CREATE INDEX "VendorClientControl_tenantId_documentId_idx" ON "VendorClientControl"("tenantId", "documentId");

-- AddForeignKey
ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_vendorId_tenantId_fkey" FOREIGN KEY ("vendorId", "tenantId") REFERENCES "Vendor"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_documentId_tenantId_fkey" FOREIGN KEY ("documentId", "tenantId") REFERENCES "VendorDocument"("id", "tenantId") ON DELETE SET NULL ("documentId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_controlId_tenantId_fkey" FOREIGN KEY ("controlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE SET NULL ("controlId") ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security: the canonical triple
-- ═══════════════════════════════════════════════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON "VendorClientControl" TO app_user;

ALTER TABLE "VendorClientControl" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "VendorClientControl" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "VendorClientControl";
CREATE POLICY tenant_isolation ON "VendorClientControl"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS tenant_isolation_insert ON "VendorClientControl";
CREATE POLICY tenant_isolation_insert ON "VendorClientControl"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS superuser_bypass ON "VendorClientControl";
CREATE POLICY superuser_bypass ON "VendorClientControl"
    USING (current_setting('role') != 'app_user');

-- Electrical design: the workspace's setting and its equipment library
-- (Islestone module A34b; Islestone's migrations `20270117120100_canvas_kind`,
-- its second part, and `20270118120000_electrical_equipment`, sub-phases 4.6a
-- and 4.6b, same licensor; its owner decisions 411, 413, 567 and 568).
--
-- 1. TenantElectricalDesignSettings: one row a workspace, no row off. Turned
--    off, never removed, so app_user holds no DELETE.
-- 2. ElectricalEquipment: a kind of the electrical spec, a manufacturer and a
--    model, the kind's values as one JSON object and an encrypted remark. A
--    drawing copies the values, so an entry is deleted for good. The names are
--    unique in their kind without regard to case: a unique index on their
--    lower() forms, which Prisma cannot declare.

-- ─── 1) Tables ────────────────────────────────────────────────────
CREATE TABLE "pm"."TenantElectricalDesignSettings" (
    "tenantId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantElectricalDesignSettings_pkey" PRIMARY KEY ("tenantId")
);

CREATE TABLE "pm"."ElectricalEquipment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "manufacturer" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "valuesJson" JSONB NOT NULL,
    "remark" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ElectricalEquipment_pkey" PRIMARY KEY ("id")
);

-- ─── 2) Indexes and keys ──────────────────────────────────────────
CREATE INDEX "ElectricalEquipment_tenantId_kind_idx" ON "pm"."ElectricalEquipment"("tenantId", "kind");
CREATE UNIQUE INDEX "ElectricalEquipment_names_unique" ON "pm"."ElectricalEquipment"("tenantId", "kind", lower("manufacturer"), lower("model"));

ALTER TABLE "pm"."TenantElectricalDesignSettings" ADD CONSTRAINT "TenantElectricalDesignSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 3) Checks ────────────────────────────────────────────────────
ALTER TABLE "pm"."TenantElectricalDesignSettings" ADD CONSTRAINT "TenantElectricalDesignSettings_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_kind_known" CHECK ("kind" IN (
    'pv-module', 'optimiser', 'combiner-box', 'inverter', 'hybrid-inverter', 'charge-controller',
    'battery', 'meter', 'monitoring-device', 'generator', 'ev-charger'
));
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_names_length" CHECK (
    char_length("manufacturer") BETWEEN 1 AND 120 AND char_length("model") BETWEEN 1 AND 120
);
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_values_object" CHECK (jsonb_typeof("valuesJson") = 'object');
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_remark_ciphertext" CHECK ("remark" IS NULL OR "remark" ~ '^v[12]:');
ALTER TABLE "pm"."ElectricalEquipment" ADD CONSTRAINT "ElectricalEquipment_version_positive" CHECK ("version" >= 1);

-- ─── 4) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantElectricalDesignSettings" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."TenantElectricalDesignSettings" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ElectricalEquipment" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['TenantElectricalDesignSettings', 'ElectricalEquipment']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;

-- Inflect Business P02.1c (U20, owner decision 2026-12-13): payroll, bank and
-- treasury data are reached through RESTRICTED permission keys that no role
-- carries, OWNER and ADMIN included. A person holds one only while an OWNER
-- has granted it to their membership, and the grant is this column.
--
-- Additive and rolling-deploy safe: a NOT NULL column with a constant default
-- is a catalogue change on PostgreSQL 11+, every existing membership reads an
-- empty array, and an older container never selects the column. No key
-- reaches anybody until an OWNER grants it; nothing is backfilled.
--
-- The column is text, not an enum, on purpose: a key added later is a change
-- to the CHECK below and to `RESTRICTED_PERMISSION_KEYS`, never an
-- `ALTER TYPE … ADD VALUE` that an older Prisma client fails to read.
--
-- FORWARD-ONLY. Rolling the application back leaves the column unread: an
-- older build ignores it and resolves every restricted key false, which is
-- the narrower answer. Dropping it would discard who was granted what; the
-- audit trail keeps every change regardless.

ALTER TABLE "TenantMembership"
    ADD COLUMN "restrictedAccess" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Only the known restricted keys. `<@` admits the empty array.
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_restricted_access_known"
    CHECK ("restrictedAccess" <@ ARRAY['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view']::TEXT[]);

-- An External auditor and a Client hold nothing (`noPermissions()`), and a
-- grant must not make either of them an exception.
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_restricted_access_not_confined"
    CHECK (cardinality("restrictedAccess") = 0 OR "role" NOT IN ('EXTERNAL_AUDITOR', 'CLIENT'));

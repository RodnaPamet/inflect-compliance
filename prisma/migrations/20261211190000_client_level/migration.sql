-- Infleqt Audit 2b (#6232): a Client's level, on the membership (owner
-- decisions 8 and 19). A new type and a nullable column: a container whose
-- Prisma client predates them never selects the column, and nothing writes a
-- CLIENT membership until 2c, so no row needs a value.

CREATE TYPE "ClientLevel" AS ENUM ('MANAGER', 'CONTRIBUTOR');

ALTER TABLE "TenantMembership" ADD COLUMN "clientLevel" "ClientLevel";

-- The level is set exactly when the role is CLIENT: a Client without one
-- would read as nobody's level, and a level on any other role would mean
-- nothing. Added NOT VALID and validated in the same migration: no CLIENT
-- membership exists yet (2a shipped the role with no writer), and the column
-- was just added NULL, so every existing row already satisfies it.
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_client_level_iff_client"
    CHECK (("role" = 'CLIENT') = ("clientLevel" IS NOT NULL))
    NOT VALID;

ALTER TABLE "TenantMembership"
    VALIDATE CONSTRAINT "TenantMembership_client_level_iff_client";

-- Infleqt Audit 2c (#6233): a Client's invitation carries its level to the
-- membership it becomes. A nullable column; no invitation names CLIENT before
-- this deploy (2a shipped the role with no writer), so every existing row
-- satisfies the CHECK, which is validated in place.

ALTER TABLE "TenantInvite" ADD COLUMN "clientLevel" "ClientLevel";

ALTER TABLE "TenantInvite"
    ADD CONSTRAINT "TenantInvite_client_level_iff_client"
    CHECK (("role" = 'CLIENT') = ("clientLevel" IS NOT NULL))
    NOT VALID;

ALTER TABLE "TenantInvite"
    VALIDATE CONSTRAINT "TenantInvite_client_level_iff_client";

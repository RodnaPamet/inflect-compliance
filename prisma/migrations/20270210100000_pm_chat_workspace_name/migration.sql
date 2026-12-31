-- Islestone module A38c: two corrections to `20270203121000_pm_chat`, in the `pm`
-- schema.
--
--   1. The name of a connected Slack workspace gets a column name of its own. The
--      field-encryption layer seals by NAME on models outside its manifest, and
--      `nameEncrypted` is also the column of `User` and `VendorContact` that the
--      PII layer seals, so a manifest entry of that name had both layers seal it.
--      The CHECK `ChatConnection_ciphertext_shape` follows the rename.
--   2. "Sign out of all sessions" ends a person's links in every workspace, so
--      their links are read by the person alone.
--
-- A rename is safe here: no release has opened `PM_SLACK`, so the table is empty
-- everywhere and no running process reads it.

-- RenameColumn
ALTER TABLE "pm"."ChatConnection" RENAME COLUMN "nameEncrypted" TO "workspaceNameEncrypted";

-- CreateIndex
CREATE INDEX "ChatIdentity_userId_idx" ON "pm"."ChatIdentity"("userId");

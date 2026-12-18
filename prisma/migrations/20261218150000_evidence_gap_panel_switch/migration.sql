-- EVIDENCE-GAP PANEL SWITCH (owner decision, 2026-12-18; F2 of
-- docs/reasoning/ROADMAP.md).
--
-- Forward-only and additive: one boolean column, NOT NULL with a default, so
-- every existing row reads FALSE and the previous image — which neither reads
-- nor writes the column — is unchanged. Adding a column with a constant
-- default is a catalogue-only change in Postgres 11+ (no table rewrite).
--
-- Default FALSE because the panel is an advisory projection a workspace opts
-- into: nothing is shown, and nothing is computed, until an admin turns it on.
--
-- ROLLBACK. Turning the switch off hides the panel and stops the projection
-- for that workspace at once. Removing the column is a FORWARD migration
-- (`ALTER TABLE "TenantSecuritySettings" DROP COLUMN "evidenceGapPanelEnabled"`)
-- shipped after an image that no longer reads it — never a revert of this
-- file (docs/change-management-policy.md: migrations forward-fix).

-- AlterTable
ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN "evidenceGapPanelEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Infleqt Audit 0b — AN ORGANIZATION HAS A PRODUCT EDITION.
--
-- `docs/infleqt-audit-roadmap.md`, owner decisions of 2026-12-10: Infleqt
-- Audit is Inflect Compliance narrowed for one organization's people, in the
-- same app and database. This column holds which product an organization's
-- workspaces show.
--
-- ─── Default COMPLIANCE, so nothing moves ───────────────────────────
--
-- Every existing organization reads COMPLIANCE, which is the whole product as
-- it is today. The column is NOT NULL with a constant default, so the ADD is a
-- catalogue change and rewrites no rows. A workspace with no organization has
-- no edition to read and is COMPLIANCE by the reader's rule.
--
-- ─── A new type and a new column, in one deploy ─────────────────────
--
-- A container built before this migration selects the Organization columns it
-- knows by name and never reads this one. The audit action's `ADD VALUE`
-- affects only a reader that meets a row carrying it, and only the new
-- usecase writes one (the argument `20261030120000_org_agent_switches` made).

CREATE TYPE "ProductEdition" AS ENUM ('COMPLIANCE', 'AUDIT');

ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_PRODUCT_EDITION_CHANGED';

ALTER TABLE "Organization"
    ADD COLUMN "productEdition" "ProductEdition" NOT NULL DEFAULT 'COMPLIANCE';

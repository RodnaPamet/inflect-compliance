-- Infleqt Audit 3e part 2 (#6240; owner decisions 75 and 76): a client user's
-- own switch for the Monday summary email. On by default, read only for a
-- CLIENT membership; it is the only client email its reader can turn off. A
-- plain column with a default: no backfill, no lock beyond the catalogue
-- update, and an older container ignores it.
ALTER TABLE "TenantMembership"
    ADD COLUMN "clientWeeklySummary" BOOLEAN NOT NULL DEFAULT true;

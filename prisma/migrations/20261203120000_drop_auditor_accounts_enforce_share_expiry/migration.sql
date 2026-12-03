-- #6046 (auditor step 17) — the last clean-up of the auditor programme (#6029).
--
-- ─── 1. Drop the retired "auditor accounts" list ─────────────────────────────
--
-- `AuditorAccount` recorded named external auditors and `AuditorPackAccess` the
-- packs each was meant to see. They gave nobody access: no sign-in, no grant.
-- External auditors are invited from Admin → External auditors since #6044, with
-- their own grant (`ExternalAuditorGrant`). #6045 removed every writer and every
-- reader but one, and kept the tables one release so the audit log could still
-- name the auditors its old `AUDITOR_*` rows refer to. That last reader
-- (`AuditLogRepository.resolvePeople`) stops reading them in this release: such a
-- row now reads "Removed auditor list entry" (owner decision, 2026-12-03).
--
-- No trigger or view reads either table. Their RLS policies, grants, indexes and
-- foreign keys go with them. The child is dropped before its parent, then the
-- enum only `AuditorAccount.status` used.
--
-- FORWARD-ONLY. The rows are not recoverable from the database once this runs.
-- The audit trail (`AuditLog`) keeps every row about them, by id.

DROP TABLE IF EXISTS "AuditorPackAccess";
DROP TABLE IF EXISTS "AuditorAccount";
DROP TYPE IF EXISTS "AuditorStatus";

-- ─── 2. A share link always expires, in the database ─────────────────────────
--
-- #6032 made every new link expire (30 days by default, at most 365) and gave
-- each open-ended link 30 days from its deploy, but left the column nullable so a
-- container of the previous build could still write mid-deploy. Every build
-- since writes an expiry. This runs the same backfill again, for any row such a
-- container wrote, then makes NULL unrepresentable.
--
-- A CHECK rather than `ALTER COLUMN … SET NOT NULL`: Prisma keeps the column
-- optional (it models no CHECK, so there is no `migrate diff` residue and no
-- client-type change), and the NOT VALID → conditional VALIDATE order is the
-- house shape (20261019005000_custom_role_base_role_check) that never fails
-- `migrate deploy` on a row nobody here can see. After the backfill there can be
-- no offending row; the WARNING branch is the belt to that brace.
--
-- Post-deploy, confirm with:
--   SELECT conname, convalidated FROM pg_constraint
--    WHERE conname = 'AuditPackShare_expiresAt_required';

UPDATE "AuditPackShare"
SET "expiresAt" = COALESCE("revokedAt", CURRENT_TIMESTAMP + INTERVAL '30 days')
WHERE "expiresAt" IS NULL;

ALTER TABLE "AuditPackShare"
    ADD CONSTRAINT "AuditPackShare_expiresAt_required"
    CHECK ("expiresAt" IS NOT NULL)
    NOT VALID;

DO $$
DECLARE
    offending INTEGER;
BEGIN
    SELECT COUNT(*) INTO offending
    FROM "AuditPackShare"
    WHERE "expiresAt" IS NULL;

    IF offending = 0 THEN
        ALTER TABLE "AuditPackShare"
            VALIDATE CONSTRAINT "AuditPackShare_expiresAt_required";
    ELSE
        RAISE WARNING
            '#6046: % AuditPackShare row(s) have no expiry after the backfill. '
            'CHECK "AuditPackShare_expiresAt_required" is left NOT VALID: new writes are enforced. '
            'A person must review them, then VALIDATE the constraint.',
            offending;
    END IF;
END $$;

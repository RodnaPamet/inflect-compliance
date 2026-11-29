-- #6032 — a share link always expires, and its opens are recorded.
--
-- 1. Two columns on "AuditPackShare": the last valid open and how many there
--    have been. Additive; a container of the previous build ignores them.
ALTER TABLE "AuditPackShare" ADD COLUMN "lastOpenedAt" TIMESTAMP(3);
ALTER TABLE "AuditPackShare" ADD COLUMN "openCount" INTEGER NOT NULL DEFAULT 0;

-- 2. Every open-ended link gets an expiry (owner decision, 2026-11-29, #6029
--    decision 6): a live one expires 30 days after this migration runs; a
--    revoked one, which no longer works anyway, is given its revocation time,
--    so no row claims it could still be opened later.
--
--    The column stays nullable: a container of the previous build can still
--    write a link with no expiry while the deploy rolls. #6046 runs this
--    backfill again and then adds NOT NULL.
UPDATE "AuditPackShare"
SET "expiresAt" = COALESCE("revokedAt", CURRENT_TIMESTAMP + INTERVAL '30 days')
WHERE "expiresAt" IS NULL;

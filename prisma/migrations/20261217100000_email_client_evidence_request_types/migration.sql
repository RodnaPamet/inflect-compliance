-- Infleqt Audit 3e (#6240) — the three emails a client user receives beside
-- the opening one (owner decisions 73 and 75, 2026-12-17): a request returned
-- to them for more, a request coming due, and the weekly summary of what they
-- still have to answer. The reasoning lives beside each member in
-- prisma/schema/enums.prisma.
--
-- ITS OWN MIGRATION, one release before the first writer (3e part 2): an enum
-- addition commits outside the surrounding transaction, and `IF NOT EXISTS`
-- keeps a re-run a no-op (tests/guardrails/migration-enum-isolation).
--
-- ROLLING-DEPLOY SAFETY. `ADD VALUE` only, and nothing writes them yet, so a
-- worker that has not heard of them never reads one.
--
-- ORDINAL. Appended last, in the order prisma/schema/enums.prisma declares
-- them; both pinned EmailNotificationType sequences in
-- tests/guardrails/enum-member-order-matches-migrations.test.ts end with them.
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'EVIDENCE_REQUEST_RETURNED';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'EVIDENCE_REQUEST_DUE';
ALTER TYPE "EmailNotificationType" ADD VALUE IF NOT EXISTS 'CLIENT_REQUEST_DIGEST';

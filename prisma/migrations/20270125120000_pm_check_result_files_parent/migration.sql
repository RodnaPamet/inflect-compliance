-- Islestone module A32d: a checklist record's result may have files, its evidence
-- (Islestone's sub-phase 4.5b, same licensor). The value alone: PostgreSQL uses a
-- new enum value only once the transaction that added it has committed, so the
-- CHECKs that name it are the next migration's.
--
-- The previous release writes and reads the three values it knows.

ALTER TYPE "pm"."AttachmentParent" ADD VALUE IF NOT EXISTS 'CHECK_RESULT';

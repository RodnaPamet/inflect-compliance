-- Islestone module A32a: a page may have files (Islestone's sub-phase 4.4c, same
-- licensor). The value alone: PostgreSQL uses a new enum value only once the
-- transaction that added it has committed, so the CHECKs that name it are the
-- next migration's.
--
-- The previous release writes and reads the two values it knows.

ALTER TYPE "pm"."AttachmentParent" ADD VALUE IF NOT EXISTS 'PAGE';

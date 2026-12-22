-- Islestone module A32f: a completed checklist record's PDF is an attachment of
-- the record (Islestone's migration 20270116120000_attachment_parent_checklist_record,
-- its sub-phase 4.5c, same licensor). The value alone: PostgreSQL uses a new enum
-- value only once the transaction that added it has committed, so the CHECKs that
-- name it are the next migration's.
--
-- The previous release writes and reads the four values it knows.

ALTER TYPE "pm"."AttachmentParent" ADD VALUE IF NOT EXISTS 'CHECKLIST_RECORD';

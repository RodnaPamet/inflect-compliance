-- Islestone module A32h: an image inside a page's text or on a canvas is an
-- attachment of the page with the placement EMBEDDED (Islestone's migration
-- 20270109120000_file_enums, its sub-phase 4.4, same licensor). The value alone:
-- PostgreSQL uses a new enum value only once the transaction that added it has
-- committed, so the CHECKs that name it are the next migration's.
--
-- The previous release neither writes nor reads the column.

ALTER TYPE "pm"."AttachmentPlacement" ADD VALUE IF NOT EXISTS 'EMBEDDED';

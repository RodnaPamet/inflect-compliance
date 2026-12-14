-- Inflect Business P07.1: the statuses and history steps of CRM's manual
-- handoff to finance's own books (a handoff file, or an invoice reference
-- attached by hand).
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's CHECKs and partial
-- indexes name them. Nothing writes them until that migration's code ships,
-- and no workspace in production holds CRM.
ALTER TYPE "CrmInvoiceIntentStatus" ADD VALUE IF NOT EXISTS 'HANDED_OFF';
ALTER TYPE "CrmInvoiceIntentStatus" ADD VALUE IF NOT EXISTS 'LINKED';
ALTER TYPE "CrmInvoiceIntentStatus" ADD VALUE IF NOT EXISTS 'IN_REVIEW';
ALTER TYPE "CrmInvoiceIntentEventKind" ADD VALUE IF NOT EXISTS 'HANDED_OFF';
ALTER TYPE "CrmInvoiceIntentEventKind" ADD VALUE IF NOT EXISTS 'LINKED';
ALTER TYPE "CrmInvoiceIntentEventKind" ADD VALUE IF NOT EXISTS 'REVIEW_OPENED';
ALTER TYPE "CrmInvoiceIntentEventKind" ADD VALUE IF NOT EXISTS 'REVIEW_RESOLVED';

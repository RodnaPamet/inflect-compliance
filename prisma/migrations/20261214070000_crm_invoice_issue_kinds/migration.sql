-- Inflect Business P07.3: the status and history step of issuing an invoice
-- intent through an accounting connection.
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's CHECKs and partial
-- indexes name them. Nothing writes them until that migration's code ships,
-- and no workspace in production holds CRM.
ALTER TYPE "CrmInvoiceIntentStatus" ADD VALUE IF NOT EXISTS 'ISSUING';
ALTER TYPE "CrmInvoiceIntentEventKind" ADD VALUE IF NOT EXISTS 'ISSUE_STARTED';

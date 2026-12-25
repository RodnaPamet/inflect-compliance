-- Inflect Business P25.3c, on its own: the value CRM's stock connection gains
-- when ERP's inventory becomes a read-only stock provider.
--
-- Readers before writers: a Prisma client that predates the value fails every
-- read of a row carrying it, so this ships in an earlier deploy than anything
-- that can write it, and nothing else is in this file.
ALTER TYPE "CrmStockProvider" ADD VALUE IF NOT EXISTS 'ERP_INVENTORY';

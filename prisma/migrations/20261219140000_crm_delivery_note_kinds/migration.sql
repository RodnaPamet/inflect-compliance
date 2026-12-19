-- Inflect Business P10.3: the account timeline's fact for an issued delivery note.
--
-- In a migration of its own: a new enum value cannot be used in the
-- transaction that adds it. Nothing writes it until that code ships, and no
-- workspace in production holds CRM.
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ORDER_DELIVERY_NOTE_ISSUED';

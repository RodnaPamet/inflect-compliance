-- Inflect Business P09.3a: the values delivery outcomes use, in a migration
-- of their own so the next one may name them.

-- CreateEnum
CREATE TYPE "CrmMarketingEventKind" AS ENUM ('DELIVERED', 'SOFT_BOUNCE', 'HARD_BOUNCE', 'COMPLAINT', 'UNSUBSCRIBED');

-- AlterEnum
ALTER TYPE "CrmRecordSource" ADD VALUE IF NOT EXISTS 'DELIVERY_EVENT';

-- Inflect Business P09.2a2: the values campaign dispatch uses, in a migration
-- of their own so the next one may name them.

-- CreateEnum
CREATE TYPE "CrmCampaignDeliveryStatus" AS ENUM ('SUBMITTING', 'ACCEPTED', 'REFUSED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CrmMarketingSinkEntryKind" AS ENUM ('SUPPRESSED', 'UNSUPPRESSED', 'WITHDRAWN', 'GRANTED');

-- AlterEnum
ALTER TYPE "CrmRecordSource" ADD VALUE IF NOT EXISTS 'PROVIDER_RECORD';

-- AlterEnum
ALTER TYPE "CrmSuppressionSource" ADD VALUE IF NOT EXISTS 'PROVIDER_RECORD';

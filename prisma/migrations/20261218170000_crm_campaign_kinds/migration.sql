-- Inflect Business P09.2: the steps a campaign takes from a frozen audience
-- to a send.
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's CHECKs and triggers name
-- them. Nothing writes them until that migration's code ships, and no
-- workspace in production holds CRM.
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'READY';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'SENDING';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'PAUSED';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'SENT';
ALTER TYPE "CrmCampaignStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

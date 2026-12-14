-- Inflect Business P05.1b: what a CRM task records on its account's timeline.
--
-- In a migration of their own: a new enum value cannot be used in the
-- transaction that adds it, and the next migration's partial unique index
-- names them.
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_CREATED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_COMPLETED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_REOPENED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_CANCELLED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_REASSIGNED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'TASK_RESCHEDULED';

-- Islestone module A36a: automation rules on a date and on a schedule (module map;
-- Islestone's migration 20270124120400_automation_schedules, its sub-phase 5.1d, same
-- licensor; its owner decisions 620, 632 and 633), in the `pm` schema.
--
-- 1) Prisma's DDL: a rule's schedule and its next fire, and on the outbox the one
--    rule an event is for and the time before which it is not handled. Four
--    nullable columns, so no table is rewritten.
-- 2) What Prisma cannot declare: the CHECKs. A schedule is set on the four triggers a
--    schedule drives and on no other; only a recurring rule that is On has a next
--    fire; an event of those four names its rule and no other event does.
--
-- No rule on those triggers exists: the save refused them until now. The previous
-- release writes neither column, and its rows pass every CHECK. Each construct has a
-- test (tests/integration/pm-automation-schedules.test.ts).
--
-- Rollback: archive the rules on those four triggers first; then the CHECKs and the
-- columns may be dropped.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."PmAutomationRule" ADD COLUMN     "nextFireAt" TIMESTAMP(3),
ADD COLUMN     "scheduleConfigJson" JSONB;

-- AlterTable
ALTER TABLE "pm"."AutomationEvent" ADD COLUMN     "dueAt" TIMESTAMP(3),
ADD COLUMN     "targetRuleId" TEXT;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_schedule_iff_trigger" CHECK (
    ("scheduleConfigJson" IS NOT NULL) = ("triggerEvent" IN ('WORK_ITEM_DUE', 'CYCLE_STARTED', 'MILESTONE_DUE', 'RULE_SCHEDULE_FIRED'))
);
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_schedule_object" CHECK ("scheduleConfigJson" IS NULL OR jsonb_typeof("scheduleConfigJson") = 'object');
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_next_fire_recurring_only" CHECK (
    "nextFireAt" IS NULL OR ("triggerEvent" = 'RULE_SCHEDULE_FIRED' AND "status" = 'ENABLED')
);
ALTER TABLE "pm"."AutomationEvent" ADD CONSTRAINT "AutomationEvent_scheduled_names_rule" CHECK (
    ("targetRuleId" IS NOT NULL) = ("event" IN ('WORK_ITEM_DUE', 'CYCLE_STARTED', 'MILESTONE_DUE', 'RULE_SCHEDULE_FIRED'))
);

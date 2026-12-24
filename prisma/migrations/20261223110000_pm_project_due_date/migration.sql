-- Islestone module A14: a PM project's due date (module map; Islestone's
-- sub-phase 3.1a, same licensor; its owner decision 188, ADR 0002 §16 and
-- ADR 0010 §3). Optional and date-only, like a milestone's: a deadline for
-- the schedule and nothing else. No CHECK and no index: it is never refused
-- against its items' or milestones' dates, and it is read with its project.
--
-- An added nullable column: the previous image neither reads nor writes it.

-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN     "dueDate" DATE;

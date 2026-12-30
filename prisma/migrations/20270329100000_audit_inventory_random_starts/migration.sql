-- Infleqt Audit 7b: a count drawn by value has a new random start in each step.
--
-- Additive: one column that may be empty, and wider rules of what a row may hold. No
-- row is changed: a count drawn before stays of version 1, and the build before this
-- one still writes such counts. The checks read both tables once, which are small.

-- AlterTable
ALTER TABLE "AuditInventoryCountLine" ADD COLUMN "secondHitAt" DECIMAL(30,6);

ALTER TABLE "AuditInventoryCountLine"
    ADD CONSTRAINT "AuditInventoryCountLine_second_hit_shape" CHECK (
        "secondHitAt" IS NULL OR ("hitAt" IS NOT NULL AND "secondHitAt" > "hitAt" AND "secondHitAt" <= "runningTo"));

-- By value, version 2 has a seed, and it has one exactly when something was left to
-- chance. A hit in its first step then goes with it.
ALTER TABLE "AuditInventoryCount"
    DROP CONSTRAINT "AuditInventoryCount_random_shape",
    ADD CONSTRAINT "AuditInventoryCount_chance_shape" CHECK (
        CASE WHEN "method" = 'VALUE' AND "methodVersion" = 2 THEN ("seed" IS NULL) = ("startAt" IS NULL)
             ELSE "methodVersion" = 1 AND ("method" = 'RANDOM') = ("seed" IS NOT NULL) END);

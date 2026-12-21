-- Islestone module A10b: a repeat whose copy would break its type's field set
-- is held with this reason (Islestone's sub-phase 2.4b, its owner decision
-- 111, same licensor). A bare ADD VALUE, alone in its migration
-- (tests/guardrails/migration-enum-isolation.test.ts).
ALTER TYPE "pm"."RecurrenceHold" ADD VALUE 'FIELD_SET_UNMET';

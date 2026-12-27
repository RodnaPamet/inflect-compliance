-- Islestone module 8.1c, in the `pm` schema: one more reason why an agent's run on a
-- work item did not start. The AI that the module's plan includes for the month is
-- used up.
--
-- The CHECK alone, with that value let through. No release writes it yet: there is no
-- amount for anybody (`AI_TOKENS_A_SEAT`, `src/lib/billing/module-ai-allowance.ts`),
-- and the page of a container from before this one has no words for it. So the readers
-- are out before the first writer.
--
-- The two go together, so that no moment is without the CHECK. NOT VALID holds the
-- table only while the constraint is written down; the rows are read after it.

BEGIN;
ALTER TABLE "pm"."DelegateSession" DROP CONSTRAINT "DelegateSession_start_refusal";
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_start_refusal"
    CHECK (("startRefusal" IS NULL OR "startRefusal" IN ('NOT_ALLOWED', 'NOT_RUNNABLE', 'TEXT_REFUSED', 'BUDGET', 'AGENT_BUDGET', 'GROUP_BUDGET', 'MODULE_ALLOWANCE', 'BUSY', 'OTHER'))
       AND ("startRefusal" IS NOT NULL AND "startRefusal" <> 'BUSY') = ("endReason" IS NOT NULL AND "endReason" = 'NOT_STARTED')) NOT VALID;
COMMIT;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_start_refusal";

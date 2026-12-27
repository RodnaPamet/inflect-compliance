/**
 * How large a plan the assistant is told to write in one answer (Islestone
 * module 7.1b), here and nowhere else. Not a limit of a plan: a run of an agent,
 * and an agent of a workspace's own, may send all of `PLAN_LIMITS`.
 *
 * An answer has 60 seconds for its reads, for the plan and, where the plan is
 * refused, for the whole plan again. At about 80 tokens an item and 75 tokens a
 * second that is some twenty items. The speed is an estimate, not a measurement;
 * `tests/unit/pm/plan.test.ts` holds the arithmetic.
 *
 * A file of its own, without the plan's schemas: the module's assistant
 * declaration reads it, and that one is read in the browser too.
 */
export const ASSISTANT_PLAN_ITEMS = 20;

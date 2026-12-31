/**
 * The bounds of a work item's review steps (Islestone modules A13a and A36b;
 * Islestone's `domain/review-limits.ts`, same licensor): apart from the rules
 * (`./review-steps`), so a client-safe schema that only counts, as an automation
 * rule's "Add review step" does, brings none of them along.
 */
/** Bounds the usecases and the request schemas share. */
export const REVIEW_LIMITS = {
    /** Steps in one round. */
    maxSteps: 10,
    /** Members named on one step. */
    maxMembersPerStep: 25,
    /** Recipient lists named on one step (A13e). */
    maxListsPerStep: 5,
    /** A step's name. */
    stepNameMax: 120,
    /** The working days a step is due after it opens. */
    minDueInWorkingDays: 1,
    maxDueInWorkingDays: 60,
    /** A response's text (Islestone's decision 157). */
    responseTextMax: 4000,
} as const;

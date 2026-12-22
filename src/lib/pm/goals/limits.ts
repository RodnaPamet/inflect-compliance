/**
 * The goal and initiative limits the forms and the request schemas share
 * (Islestone module A16; Islestone's `src/lib/goals/limits.ts`, same
 * licensor; the CHECKs in migration `20261231100000_pm_goals`). Client-safe.
 */

/** A goal's title, an outcome stated as a sentence (CHECK 1..200). */
export const GOAL_TITLE_MAX = 200;
/** An initiative's name, like a project's (CHECK 1..120). */
export const INITIATIVE_NAME_MAX = 120;
/** A description's longest length before encryption. */
export const GOAL_DESCRIPTION_MAX = 10_000;

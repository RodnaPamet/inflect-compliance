/**
 * What the calculations over whole lists share (Infleqt Audit 7c, and 7d and 7e as
 * they come): their procedures, their sizes, and what a person says about one. Pure.
 */

export const RUN_PROCEDURES = ['VALUATION', 'AGEING', 'COUNT_COMPARISON'] as const;
export type RunProcedure = (typeof RUN_PROCEDURES)[number];

/** Of one procedure in an audit, those set aside left out. */
export const RUNS_LIVE_MAX: Readonly<Record<RunProcedure, number>> = { VALUATION: 20, AGEING: 20, COUNT_COMPARISON: 100 };
/** Valuations and ageings of an audit together, those set aside included: their rows stay. */
export const RUNS_KEPT_MAX = 100;
/** More than an audit holds of every procedure, for a read of them all. */
export const RUNS_PER_AUDIT_READ = 1_000;

/** The largest rows of each outcome are kept; the counts beside them are of every item. */
export const RESULTS_LISTED_MAX = 10_000;
export const RESULTS_PAGE = 50;

/** One statement, and the transaction around it with what is asked before and after. */
export const CALCULATION_TIMEOUT_MS = 60_000;
export const CALCULATION_TRANSACTION_MS = 90_000;
/** In a workspace. */
export const CALCULATIONS_AN_HOUR = 30;
/** Reading more rows than this together, a calculation takes the turn of the imports. */
export const LARGE_CALCULATION_ROWS = 200_000;

export const RUN_SET_ASIDE_CODES = ['WRONG_DATA', 'WRONG_SETTINGS', 'OTHER_REASON'] as const;
export type RunSetAsideCode = (typeof RUN_SET_ASIDE_CODES)[number];

/** `ERROR`, or why a listed difference is none: the price used is not what these goods go for, or the client wrote them down in another account. */
export const RUN_DECISION_CODES = ['ERROR', 'PRICE_NOT_TYPICAL', 'WRITTEN_DOWN_ELSEWHERE', 'UNIT_DIFFERENCE', 'OTHER'] as const;
export type RunDecisionCode = (typeof RUN_DECISION_CODES)[number];

export const CALCULATION_WAITS_FOR = ['ANOTHER_CALCULATION', 'CLIENT_DATA', 'QUIET_HOURS', 'HOUR_IS_FULL'] as const;
/** What a calculation that did not start waits for. `CLIENT_DATA`: an import, or the adding up of one. */
export type CalculationWaitsFor = (typeof CALCULATION_WAITS_FOR)[number];

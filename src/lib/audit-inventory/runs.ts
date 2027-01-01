/**
 * What the calculations over whole lists share (Infleqt Audit 7c, 7d and 7e): their procedures, their sizes, and what a person says about one. Pure.
 */
import { AGEING_DECISION_CODES } from './ageing';
import { COMPARISON_DECISION_CODES } from './count-comparison';
import { MARGIN_DECISION_CODES } from './margin';

export const RUN_PROCEDURES = ['VALUATION', 'AGEING', 'COUNT_COMPARISON', 'MARGIN'] as const;
export type RunProcedure = (typeof RUN_PROCEDURES)[number];

/** Of one procedure in an audit, those set aside left out. */
export const RUNS_LIVE_MAX: Readonly<Record<RunProcedure, number>> = { VALUATION: 20, AGEING: 20, COUNT_COMPARISON: 100, MARGIN: 20 };
/** The calculations over whole files of an audit together, comparisons apart, those set aside included: their rows stay. */
export const RUNS_KEPT_MAX = 100;
/** More than an audit holds of every procedure, for a read of them all. */
export const RUNS_PER_AUDIT_READ = 1_000;

/** The largest rows of each outcome are kept; the counts beside them are of every item. */
export const RESULTS_LISTED_MAX = 10_000;
export const RESULTS_PAGE = 50;

/** Reading more rows than this together, a calculation takes the turn of the imports and may take longer. */
export const LARGE_CALCULATION_ROWS = 200_000;
/** One statement, and one that is large: a million items against three million sales and as many purchases has to fit. */
export const CALCULATION_TIMEOUT_MS = 60_000;
export const LARGE_CALCULATION_TIMEOUT_MS = 180_000;
/** The transaction around either, with what is asked before and after. A page waits a little longer (`use-make.ts`). */
export const CALCULATION_TRANSACTION_MS = 210_000;
/** In a workspace, those that were refused or stopped on the way included. */
export const CALCULATIONS_AN_HOUR = 30;

export const RUN_SET_ASIDE_CODES = ['WRONG_DATA', 'WRONG_SETTINGS', 'OTHER_REASON'] as const;
export type RunSetAsideCode = (typeof RUN_SET_ASIDE_CODES)[number];

/**
 * `ERROR`, or why a listed difference is none: the price used is not what these goods go
 * for, transport or duty belongs to their cost beside the last purchase, or the client
 * wrote them down in another account. Of a valuation.
 */
export const VALUATION_DECISION_CODES = ['ERROR', 'PRICE_NOT_TYPICAL', 'OTHER_COSTS', 'WRITTEN_DOWN_ELSEWHERE', 'UNIT_DIFFERENCE', 'OTHER'] as const;
/** Each procedure offers its own (`ageing.ts` has the ageing's); a decision about a row is refused a code of another. */
export const DECISION_CODES_OF: Readonly<Record<RunProcedure, readonly string[]>> = { VALUATION: VALUATION_DECISION_CODES, AGEING: AGEING_DECISION_CODES, COUNT_COMPARISON: COMPARISON_DECISION_CODES, MARGIN: MARGIN_DECISION_CODES };
export type RunDecisionCode = (typeof VALUATION_DECISION_CODES)[number] | (typeof AGEING_DECISION_CODES)[number] | (typeof COMPARISON_DECISION_CODES)[number] | (typeof MARGIN_DECISION_CODES)[number];
export const RUN_DECISION_CODES = [...new Set([...VALUATION_DECISION_CODES, ...AGEING_DECISION_CODES, ...COMPARISON_DECISION_CODES, ...MARGIN_DECISION_CODES])] as unknown as readonly [RunDecisionCode, ...RunDecisionCode[]];

export const CALCULATION_WAITS_FOR = ['ANOTHER_CALCULATION', 'CLIENT_DATA', 'QUIET_HOURS', 'HOUR_IS_FULL'] as const;
/** What a calculation that did not start waits for. `CLIENT_DATA`: an import, or the adding up of one. */
export type CalculationWaitsFor = (typeof CALCULATION_WAITS_FOR)[number];

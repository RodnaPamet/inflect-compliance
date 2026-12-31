/**
 * WHAT AN EXCEPTION OF THE INVENTORY WORK IS RAISED AS (Infleqt Audit 7f): a finding, or
 * a request to the client. Pure: the usecase reads, decides and writes; the pages show.
 */
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { AGEING_FOUND } from './ageing';
import type { LineState } from './count';
import { COMPARISON_FOUND } from './count-comparison';
import type { RunProcedure } from './runs';
import { VALUATION_FOUND } from './valuation';

/** One act raises from 1 to this many exceptions, of one count or one calculation. */
export const FOLLOW_UPS_PER_ACT = 50;
/** Rows read for one exception: it can be raised again once what held it no longer stands. */
export const FOLLOW_UPS_READ = 20;
/** Rows of an audit read at once for the "raised before" mark. */
export const FOLLOW_UPS_OF_AUDIT = 2000;
export const FOLLOW_UP_TITLE_MAX = 200;
export const FOLLOW_UP_TEXT_MAX = 10_000;

export const FOLLOW_UP_KINDS = ['FINDING', 'REQUEST'] as const;
export type FollowUpKind = (typeof FOLLOW_UP_KINDS)[number];

/** Part 1 raises lines of a count and rows of a calculation. */
export const FOLLOW_UP_SOURCES = ['COUNT_LINE', 'RESULT'] as const;
export type FollowUpSource = (typeof FOLLOW_UP_SOURCES)[number];

export type FollowUpKey =
    | { source: 'COUNT_LINE'; countId: string; lineId: string }
    | { source: 'RESULT'; runId: string; outcome: string; rank: number };

/** One string for one exception, to compare and to take turns on. */
export const keyOf = (key: FollowUpKey): string =>
    key.source === 'COUNT_LINE' ? `line:${key.countId}:${key.lineId}` : `result:${key.runId}:${key.outcome}:${key.rank}`;

/** A finding's source, as `Finding.sourceKind` records it. */
export const FINDING_SOURCE_KIND = 'AUDIT_INVENTORY';

const ZERO = BigInt(0);

/**
 * A line of a test count is raised when it shows a difference, or could not be
 * counted: a line nobody counted is a whole error until it is checked another way.
 */
export const isRaisableLine = ({ state, difference }: { state: LineState; difference: string | null }): boolean =>
    state === 'NOT_COUNTED' || (difference !== null && toMillionths(difference) !== ZERO);

/** A row of a calculation is raised when it is one of what the procedure finds. */
export const RAISABLE_OUTCOMES: Readonly<Record<RunProcedure, readonly string[]>> = {
    VALUATION: VALUATION_FOUND,
    AGEING: AGEING_FOUND,
    COUNT_COMPARISON: COMPARISON_FOUND,
};

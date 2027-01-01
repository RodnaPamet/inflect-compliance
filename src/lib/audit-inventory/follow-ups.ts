/**
 * WHAT AN EXCEPTION OF THE INVENTORY WORK IS RAISED AS (Infleqt Audit 7f): a finding, or
 * a request to the client. Pure: the usecase reads, decides and writes; the pages show.
 */
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { AGEING_FOUND } from './ageing';
import { agreementOf } from './ledger';
import type { RegisterLook } from './register';
import type { LineState } from './count';
import { COMPARISON_FOUND } from './count-comparison';
import { MARGIN_FOUND } from './margin';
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

/** Lines of a count, rows of a calculation, items of the register, a balance in the accounts, documents of a cut-off test. */
export const FOLLOW_UP_SOURCES = ['COUNT_LINE', 'RESULT', 'ITEM', 'LEDGER', 'CUTOFF'] as const;
export type FollowUpSource = (typeof FOLLOW_UP_SOURCES)[number];

export type FollowUpKey =
    | { source: 'COUNT_LINE'; countId: string; lineId: string }
    | { source: 'RESULT'; runId: string; outcome: string; rank: number }
    | { source: 'ITEM'; datasetId: string; code: string }
    | { source: 'LEDGER'; balanceId: string }
    /** A document of the test; every check of it is the same exception. */
    | { source: 'CUTOFF'; testId: string; docNo: string; flow: string; bookedOn: string | null };

/** One string for one exception, to compare and to take turns on. */
export function keyOf(key: FollowUpKey): string {
    switch (key.source) {
        case 'COUNT_LINE':
            return `line:${key.countId}:${key.lineId}`;
        case 'RESULT':
            return `result:${key.runId}:${key.outcome}:${key.rank}`;
        case 'ITEM':
            return `item:${key.datasetId}:${key.code}`;
        case 'LEDGER':
            return `ledger:${key.balanceId}`;
        case 'CUTOFF':
            return `cutoff:${key.testId}:${key.flow}:${key.bookedOn ?? 'none'}:${key.docNo}`;
    }
}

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
    // A product that is only listed is nothing to raise.
    MARGIN: MARGIN_FOUND,
};

/** An item of the register is raised when it shows one of the register's looks. */
export const isRaisableItem = (looks: readonly RegisterLook[]): boolean => looks.length > 0;

/** A balance in the accounts is raised when the lists do not agree with it to the cent, or some of their rows have no value. */
export const isRaisableBalance = ({ listTotal, balance, linesWithoutValue }: { listTotal: string; balance: string; linesWithoutValue: number }): boolean =>
    linesWithoutValue > 0 || agreementOf(listTotal, balance) === null;

/** A document of a cut-off test is raised when its last check finds an error. */
export const isRaisableCheck = (judged: { isError: boolean }): boolean => judged.isError;

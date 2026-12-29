/**
 * How the results of a test count are looked at (Infleqt Audit 7b-2): the lines that
 * ask for something, each kind apart, and the largest difference first.
 *
 * Pure, and of what the server worked out: nothing is worked out here.
 */
import { toMillionths } from '@/lib/audit-datasets/kinds';
import type { LineState } from './count';
import type { NotCompared } from './results';

/** In the order a page offers them. */
export const RESULT_GROUPS = ['DIFFERENCE', 'UNDECIDED', 'NOT_COUNTED', 'CHECKED_OTHERWISE', 'SAID_OTHERWISE', 'DAMAGED', 'NOT_COMPARED', 'TO_COUNT', 'ALL'] as const;
export type ResultGroup = (typeof RESULT_GROUPS)[number];

interface GroupedLine {
    state: LineState;
    why: NotCompared | null;
    damaged: string;
    difference: string | null;
    differenceValue: string | null;
    decision: null | 'STANDS' | 'OUT_OF_DATE';
    checkedOtherwise: boolean;
    saidOtherwise: boolean;
}

const ZERO = BigInt(0);
const sizeOf = (amount: string) => {
    const whole = toMillionths(amount);
    return whole < ZERO ? -whole : whole;
};
const differs = ({ difference }: GroupedLine) => difference !== null && difference !== '0';

const IS_IN: Record<ResultGroup, (line: GroupedLine) => boolean> = {
    DIFFERENCE: differs,
    UNDECIDED: (line) => line.state === 'COUNTED' && differs(line) && line.decision !== 'STANDS',
    NOT_COUNTED: ({ state }) => state === 'NOT_COUNTED',
    CHECKED_OTHERWISE: ({ checkedOtherwise }) => checkedOtherwise,
    SAID_OTHERWISE: ({ saidOtherwise }) => saidOtherwise,
    DAMAGED: ({ damaged }) => damaged !== '0',
    /** Counted, and there is nothing to set it against, now or ever; the line says which. */
    NOT_COMPARED: ({ state, why }) => state !== 'TO_COUNT' && state !== 'WITHDRAWN' && why !== null,
    TO_COUNT: ({ state }) => state === 'TO_COUNT',
    ALL: () => true,
};

export const howManyIn = (group: ResultGroup, lines: readonly GroupedLine[]) => lines.filter(IS_IN[group]).length;

/** What a page opens on: the differences, or what there is instead of an answer when no line has one. */
export const firstGroup = (lines: readonly GroupedLine[]): ResultGroup => (['DIFFERENCE', 'NOT_COMPARED', 'TO_COUNT'] as const).find((group) => howManyIn(group, lines) > 0) ?? 'DIFFERENCE';

/** The lines of one kind. Those that differ come by what they are worth, then those without a value by how much is missing; the rest as they were given. */
export function linesOf<T extends GroupedLine>(group: ResultGroup, lines: readonly T[]): T[] {
    const its = lines.filter(IS_IN[group]);
    if (group !== 'DIFFERENCE' && group !== 'UNDECIDED') return its;
    const larger = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0);
    return its.sort((a, b) =>
        a.differenceValue !== null && b.differenceValue !== null
            ? larger(sizeOf(a.differenceValue), sizeOf(b.differenceValue))
            : a.differenceValue === null && b.differenceValue === null
              ? larger(sizeOf(a.difference!), sizeOf(b.difference!))
              : a.differenceValue === null ? 1 : -1,
    );
}

/** An amount or a quantity without its sign: the word beside it says which way it is. */
export const withoutSign = (amount: string) => amount.replace(/^-/, '');

/** Which way a difference is. Minus is a shortage, or books that are too high. */
export const wayOf = (amount: string): 'BELOW' | 'ABOVE' | 'NONE' => (amount === '0' ? 'NONE' : amount.startsWith('-') ? 'BELOW' : 'ABOVE');

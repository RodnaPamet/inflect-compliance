/** How the results of a test count are sorted into what asks for something (Infleqt Audit 7b-2). */
import { RESULT_GROUPS, firstGroup, howManyIn, linesOf, wayOf, withoutSign } from '@/lib/audit-inventory/result-groups';

const line = (id: string, more: object = {}) => ({ id, state: 'COUNTED' as const, why: null, damaged: '0', difference: '0', differenceValue: '0' as string | null, decision: null, checkedOtherwise: false, saidOtherwise: false, ...more });
type Line = Parameters<typeof linesOf>[1][number] & { id: string };
const LINES = [
    line('equal'),
    line('small', { difference: '-2', differenceValue: '-9.5' }),
    line('large', { difference: '1', differenceValue: '1000', decision: 'STANDS' }),
    line('no value, few', { difference: '3', differenceValue: null }),
    line('no value, many', { difference: '-40', differenceValue: null }),
    line('older decision', { difference: '-1', differenceValue: '-10', decision: 'OUT_OF_DATE' }),
    line('not counted', { state: 'NOT_COUNTED', difference: '-5', differenceValue: '-50' }),
    line('another way', { checkedOtherwise: true, saidOtherwise: true }),
    line('corrected since', { saidOtherwise: true }),
    line('damaged', { damaged: '7' }),
    line('another day', { why: 'COUNT_NEEDS_COMPARISON', difference: null, differenceValue: null }),
    line('to count', { state: 'TO_COUNT', why: 'TO_COUNT', difference: null, differenceValue: null }),
    line('withdrawn', { state: 'WITHDRAWN', why: 'WITHDRAWN', difference: null, differenceValue: null }),
] as unknown as Line[];

it('each line is where it asks for something, and the largest difference comes first', () => {
    const before = LINES.map(({ id }) => id);
    expect(Object.fromEntries(RESULT_GROUPS.map((group) => [group, linesOf(group, LINES).map(({ id }) => id)]))).toEqual({
        DIFFERENCE: ['large', 'not counted', 'older decision', 'small', 'no value, many', 'no value, few'],
        // What could not be counted is settled by checking it another way, not by a decision.
        UNDECIDED: ['older decision', 'small', 'no value, many', 'no value, few'],
        NOT_COUNTED: ['not counted'],
        CHECKED_OTHERWISE: ['another way'],
        SAID_OTHERWISE: ['another way', 'corrected since'],
        DAMAGED: ['damaged'],
        NOT_COMPARED: ['another day'],
        TO_COUNT: ['to count'],
        ALL: before,
    });
    expect(LINES.map(({ id }) => id)).toEqual(before);
    for (const group of RESULT_GROUPS) expect(howManyIn(group, LINES)).toBe(linesOf(group, LINES).length);
});

it('the first thing shown is what asks for something: never an empty list of differences while lines were not compared', () => {
    const of = (...ids: string[]) => LINES.filter(({ id }) => ids.includes(id));
    expect([of('equal', 'small', 'another day'), of('equal', 'another day', 'to count'), of('equal', 'to count'), of('equal', 'withdrawn'), []].map(firstGroup)).toEqual(['DIFFERENCE', 'NOT_COMPARED', 'TO_COUNT', 'DIFFERENCE', 'DIFFERENCE']);
});

it('a figure has a way and a size', () => {
    expect(['-0.5', '0', '12'].map((amount) => [wayOf(amount), withoutSign(amount)])).toEqual([['BELOW', '0.5'], ['NONE', '0'], ['ABOVE', '12']]);
});

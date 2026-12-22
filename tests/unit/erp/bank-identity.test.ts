/**
 * P20.1 — which transaction a statement line is. "Two bank feeds double
 * cash": the same receipt read twice is one movement, two real receipts of one
 * amount are two, and what cannot be told apart waits for a person.
 */
import { identifyLines, referencesDiffer, repeatedIds, statementGaps, type LineFacts, type MovementFacts } from '@/lib/erp/bank-identity';

const line = (over: Partial<LineFacts> = {}): LineFacts => ({ bookingDay: '2026-02-05', signedMinor: 30000, externalId: null, reference: null, source: 'FEED', ...over });
const held = (id: string, over: Partial<LineFacts> = {}): MovementFacts => ({ ...line({ source: 'FILE', ...over }), id });

test('the bank\'s own id settles it, once, and only with the same amount and day', () => {
    const known = [held('m1', { externalId: 'TX-1' })];
    expect(identifyLines([line({ externalId: 'TX-1' })], known)).toEqual([{ state: 'SAME', movementId: 'm1' }]);
    expect(identifyLines([line({ externalId: 'TX-1', signedMinor: 30001 })], known)).toEqual([{ state: 'REVIEW', code: 'ID_REUSED', candidateMovementId: 'm1' }]);
    expect(identifyLines([line({ externalId: 'TX-1', bookingDay: '2026-02-06' })], known)).toMatchObject([{ code: 'ID_REUSED' }]);
});

test('two receipts of one amount and day with different references are two', () => {
    expect(identifyLines([line({ reference: 'INV-8' })], [held('m1', { reference: 'INV-7' })])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ externalId: 'B', source: 'FILE' })], [held('m1', { externalId: 'A' })])).toEqual([{ state: 'NEW' }]);
});

test('an equal or missing reference is never enough: a person says', () => {
    const review = (candidateMovementId: string) => [{ state: 'REVIEW', code: 'POSSIBLE_DUPLICATE', candidateMovementId }];
    expect(identifyLines([line({ reference: 'inv 7' })], [held('m1', { reference: 'INV-7' })])).toEqual(review('m1'));
    expect(identifyLines([line()], [held('m1', { reference: 'INV-7' })])).toEqual(review('m1'));
    expect(identifyLines([line({ externalId: 'F-9' })], [held('m1', { externalId: 'A' })])).toEqual(review('m1'));
    // The candidate with the same reference is offered before the first one.
    expect(identifyLines([line({ reference: 'INV-7' })], [held('m0'), held('m1', { reference: 'INV-7' })])).toEqual(review('m1'));
});

test('a file and a feed may book it days apart; one source does not', () => {
    expect(identifyLines([line({ bookingDay: '2026-02-08' })], [held('m1')])).toMatchObject([{ state: 'REVIEW' }]);
    expect(identifyLines([line({ bookingDay: '2026-02-09' })], [held('m1')])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ bookingDay: '2026-02-06', source: 'FILE' })], [held('m1')])).toEqual([{ state: 'NEW' }]);
});

test('two alike lines of one statement never claim one movement', () => {
    expect(identifyLines([line(), line()], [held('m1')])).toEqual([{ state: 'REVIEW', code: 'POSSIBLE_DUPLICATE', candidateMovementId: 'm1' }, { state: 'NEW' }]);
    // The line the bank names takes its movement before a look-alike can.
    expect(identifyLines([line(), line({ externalId: 'TX-1' })], [held('m1', { externalId: 'TX-1' })])).toEqual([{ state: 'NEW' }, { state: 'SAME', movementId: 'm1' }]);
});

test('references compare by letters and digits; a missing one names nothing', () => {
    expect(referencesDiffer('ф. 12/2026', 'Ф-12 2026')).toBe(false);
    expect(referencesDiffer('A1', 'A2')).toBe(true);
    expect(referencesDiffer(null, 'A2')).toBe(false);
    expect(referencesDiffer('--', 'A2')).toBe(false);
});

test('an id twice in one statement is named', () => {
    expect(repeatedIds([{ externalId: 'b' }, { externalId: 'a' }, { externalId: 'b' }, { externalId: null }, { externalId: null }])).toEqual(['b']);
});

test('gaps are where balances do not follow; an overlap is not one', () => {
    const s = (id: string, periodFrom: string, periodTo: string, openingMinor: number, closingMinor: number) => ({ id, periodFrom, periodTo, openingMinor, closingMinor });
    expect(statementGaps([s('b', '2026-02-01', '2026-02-28', 1300, 1400), s('a', '2026-01-01', '2026-01-31', 1000, 1300)])).toEqual([]);
    expect(statementGaps([s('a', '2026-01-01', '2026-01-31', 1000, 1300), s('b', '2026-02-10', '2026-02-28', 1350, 1400)])).toEqual([
        { afterStatementId: 'a', beforeStatementId: 'b', fromDay: '2026-01-31', toDay: '2026-02-10', differenceMinor: 50 },
    ]);
    // A statement over days already covered neither breaks nor shortens the chain.
    expect(statementGaps([s('a', '2026-01-01', '2026-01-31', 1000, 1300), s('x', '2026-01-10', '2026-01-20', 1100, 1200), s('b', '2026-02-01', '2026-02-28', 1300, 1)])).toEqual([]);
});

/**
 * P20.1 — which transaction a statement line is. "Two bank feeds double
 * cash": the same receipt read twice is one movement, two real receipts of one
 * amount are two, and what cannot be told apart waits for a person.
 */
import { identifyLines, referencesDiffer, repeatedIds, statementGaps, statementOrigin, type LineFacts, type MovementFacts } from '@/lib/erp/bank-identity';

const line = (over: Partial<LineFacts> = {}): LineFacts => ({ bookingDay: '2026-02-05', signedMinor: 30000, externalId: null, reference: null, origin: 'FEED:f', ...over });
const held = (id: string, over: Partial<LineFacts> = {}, ...more: Array<Partial<LineFacts>>): MovementFacts => ({
    id, signedMinor: over.signedMinor ?? 30000, sightings: [over, ...more].map((s) => line({ origin: 'FILE:m', ...s })),
});
const review = (candidateMovementId: string) => ({ state: 'REVIEW', code: 'POSSIBLE_DUPLICATE', candidateMovementId });

test('the bank\'s own id settles it, once, and only with the same amount and day', () => {
    const known = [held('m1', { externalId: 'TX-1' })];
    expect(identifyLines([line({ externalId: 'TX-1' })], known)).toEqual([{ state: 'SAME', movementId: 'm1' }]);
    expect(identifyLines([line({ externalId: 'TX-1', signedMinor: 30001 })], known)).toEqual([{ state: 'REVIEW', code: 'ID_REUSED', candidateMovementId: 'm1' }]);
    expect(identifyLines([line({ externalId: 'TX-1', bookingDay: '2026-02-06' })], known)).toMatchObject([{ code: 'ID_REUSED' }]);
});

test('one origin tells two receipts of one amount and day apart; two origins do not', () => {
    const file = { origin: 'FILE:m' };
    expect(identifyLines([line({ reference: 'INV-8', ...file })], [held('m1', { reference: 'INV-7' })])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ externalId: 'B', ...file })], [held('m1', { externalId: 'A' })])).toEqual([{ state: 'NEW' }]);
    // The feed's words or numbers for it are not the file's: a person says.
    expect(identifyLines([line({ reference: 'Payment INV-1001' })], [held('m1', { reference: 'INV-1001' })])).toEqual([review('m1')]);
    expect(identifyLines([line({ externalId: 'B' })], [held('m1', { externalId: 'A' })])).toEqual([review('m1')]);
    // Two mappings are two origins.
    expect(identifyLines([line({ reference: 'INV-8', origin: 'FILE:n' })], [held('m1', { reference: 'INV-7' })])).toEqual([review('m1')]);
});

test('every telling of a movement counts, not only the first', () => {
    // A file told of it first; the feed has since named it T-1.
    const both = held('m1', {}, { origin: 'FEED:f', externalId: 'T-1', bookingDay: '2026-02-04' });
    expect(identifyLines([line({ externalId: 'T-2' })], [both])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ externalId: 'T-1', bookingDay: '2026-02-04' })], [both])).toEqual([{ state: 'SAME', movementId: 'm1' }]);
});

test('an equal or missing reference is never enough: a person says', () => {
    expect(identifyLines([line({ reference: 'inv 7' })], [held('m1', { reference: 'INV-7' })])).toEqual([review('m1')]);
    expect(identifyLines([line()], [held('m1', { reference: 'INV-7' })])).toEqual([review('m1')]);
    // The candidate with the same reference is offered before the first one.
    expect(identifyLines([line({ reference: 'INV-7' })], [held('m0'), held('m1', { reference: 'INV-7' })])).toEqual([review('m1')]);
});

test('two origins may book it days apart; one origin means two, unless it names one payment', () => {
    expect(identifyLines([line({ bookingDay: '2026-02-08' })], [held('m1')])).toEqual([review('m1')]);
    expect(identifyLines([line({ bookingDay: '2026-02-09' })], [held('m1')])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ bookingDay: '2026-02-06', origin: 'FILE:m' })], [held('m1')])).toEqual([{ state: 'NEW' }]);
    expect(identifyLines([line({ bookingDay: '2026-02-06', origin: 'FILE:m', reference: 'INV-7' })], [held('m1', { reference: 'INV-7' })])).toEqual([review('m1')]);
});

test('two alike lines of one statement both wait while a person has not said which it is', () => {
    expect(identifyLines([line(), line()], [held('m1')])).toEqual([review('m1'), review('m1')]);
    // The line the bank names takes its movement before a look-alike can.
    expect(identifyLines([line(), line({ externalId: 'TX-1' })], [held('m1', { externalId: 'TX-1' })])).toEqual([{ state: 'NEW' }, { state: 'SAME', movementId: 'm1' }]);
});

test('an origin is the mapping of a file, or a feed connection', () => {
    expect(statementOrigin({ mappingHash: 'h', feedConnectionId: null })).not.toBe(statementOrigin({ mappingHash: 'g', feedConnectionId: null }));
    expect(statementOrigin({ mappingHash: null, feedConnectionId: 'h' })).not.toBe(statementOrigin({ mappingHash: 'h', feedConnectionId: null }));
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
    // Beginning on the day the last one ended, it may carry that day again, and nothing else.
    const jan = { ...s('a', '2026-01-01', '2026-01-31', 1000, 1300), lastDayMinor: 200 };
    expect(statementGaps([jan, s('b', '2026-01-31', '2026-02-28', 1100, 1400)])).toEqual([]);
    expect(statementGaps([jan, s('b', '2026-01-31', '2026-02-28', 9000, 9100)])).toMatchObject([{ differenceMinor: 7700 }]);
});

test('statements read in any order are chained by their days, then by their ids', () => {
    const s = (id: string, periodFrom: string, periodTo: string, openingMinor: number, closingMinor: number) => ({ id, periodFrom, periodTo, openingMinor, closingMinor });
    const chain = [s('a', '2026-01-01', '2026-01-31', 0, 100), s('b', '2026-02-01', '2026-02-15', 100, 150), s('c', '2026-02-01', '2026-02-28', 100, 200), s('d', '2026-02-01', '2026-02-28', 100, 200), s('e', '2026-03-01', '2026-03-31', 250, 300)];
    const gap = [{ afterStatementId: 'c', beforeStatementId: 'e', fromDay: '2026-02-28', toDay: '2026-03-01', differenceMinor: 50 }];
    expect(statementGaps(chain)).toEqual(gap);
    expect(statementGaps([...chain].reverse())).toEqual(gap);
    expect(statementOrigin({ mappingHash: null, feedConnectionId: null })).toBe('FILE:');
});

/** How large a test count is (Infleqt Audit 7b). The draw itself is tested against a database. */
import { FACTOR_FOR_NO_ERRORS, aboutHowMany, fileKeyOf, intervalFromMisstatement, intervalFromNumber, limitWithNoErrors, mayBeTooFewFor, ofOneList, restNotDrawnFrom } from '@/lib/audit-inventory/draw';

it('the interval is the misstatement divided by the factor, cut down to the cent', () => {
    expect([95, 90, 80].map((certainty) => FACTOR_FOR_NO_ERRORS[certainty as 95])).toEqual(['3.00', '2.31', '1.61']);
    expect(intervalFromMisstatement('30000', 95)).toBe('10000.00');
    expect(intervalFromMisstatement('45000', 95)).toBe('15000.00');
    expect(intervalFromMisstatement('30000', 90)).toBe('12987.01');
    expect(intervalFromMisstatement('30000', 80)).toBe('18633.54');
    // Cut, never rounded up, and never nothing.
    expect(intervalFromMisstatement('0.20', 95)).toBe('0.06');
    expect(intervalFromMisstatement('0.01', 95)).toBe('0.01');
});

it('the interval of a number typed is an equal share, cut down to the cent', () => {
    expect(intervalFromNumber('70000', 5)).toBe('14000.00');
    expect(intervalFromNumber('10.04', 3)).toBe('3.34');
    expect(intervalFromNumber('0.02', 500)).toBe('0.01');
});

it('says about how many lines an interval gives', () => {
    expect(aboutHowMany('70000', '10000.00')).toBe(7);
    expect(aboutHowMany('70000.01', '10000.00')).toBe(8);
    expect(aboutHowMany('0', '10000.00')).toBe(0);
});

it('says when so few lines may not be enough for the misstatement, even with no error in any', () => {
    // 5 of 70,000 stand for 14,000 each, three times which is more than 30,000.
    expect(mayBeTooFewFor('70000', 5, '30000', 95)).toBe(true);
    expect(mayBeTooFewFor('70000', 7, '30000', 95)).toBe(false);
    expect(mayBeTooFewFor('70000', 5, '30000', 80)).toBe(false);
    expect(mayBeTooFewFor('0', 5, '30000', 95)).toBeNull();
});

it('what a draw can say with no error found is its last step times the factor', () => {
    expect(limitWithNoErrors('10000.00', 95)).toBe('30000');
    expect(limitWithNoErrors('12987.01', 90)).toBe('29999.9931');
    // One item of 60,000 in 70,000 and five asked for: at first 14,000 a line, and 2,500 once it is taken. What seemed too few is enough.
    expect(mayBeTooFewFor('70000', 5, '30000', 95)).toBe(true);
    expect(limitWithNoErrors(intervalFromNumber('10000', 4), 95)).toBe('7500');
});

it('says what was left when the largest items used up the lines asked for', () => {
    const round = { total: '100.01', asked: 2, interval: '50.00', taken: 2, takenValue: '100' };
    expect(restNotDrawnFrom({ populationUnits: 3, startAt: null, rounds: [round] })).toEqual({ units: 1, value: '0.01' });
    expect(restNotDrawnFrom({ populationUnits: 2, startAt: null, rounds: [{ ...round, total: '100' }] })).toBeNull();
    expect(restNotDrawnFrom({ populationUnits: 9, startAt: '4', rounds: [round] })).toBeNull();
});

it('two imports are one list by their rows, by the client’s file, or by way of a third', () => {
    const [north, south, saved] = [fileKeyOf({ sourceFileSha256: 'f1', sheetName: 'North' }), fileKeyOf({ sourceFileSha256: 'f1', sheetName: 'South' }), fileKeyOf({ sourceFileSha256: 'f2', sheetName: null })];
    const draws = [{ id: 1, contentHash: 'a', fileKey: north }, { id: 2, contentHash: 'c', fileKey: saved }, { id: 3, contentHash: 'b', fileKey: saved }, { id: 4, contentHash: 'b', fileKey: north }, { id: 5, contentHash: 'z', fileKey: south }];
    const of = (mark: (typeof draws)[number]) => ofOneList(mark, draws, (one) => one).map(({ id }) => id);
    expect(draws.map(of)).toEqual([[1, 2, 3, 4], [1, 2, 3, 4], [1, 2, 3, 4], [1, 2, 3, 4], [5]]);
    expect(ofOneList({ contentHash: 'new', fileKey: 'new' }, draws, (one) => one)).toEqual([]);
});

/** How large a test count is (Infleqt Audit 7b). The draw itself is tested against a database. */
import { FACTOR_FOR_NO_ERRORS, aboutHowMany, intervalFromMisstatement, intervalFromNumber, isTooFewFor } from '@/lib/audit-inventory/draw';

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

it('says when so few lines could not rule out the misstatement, even with no error in any', () => {
    // 5 of 70,000 stand for 14,000 each, three times which is more than 30,000.
    expect(isTooFewFor('70000', 5, '30000', 95)).toBe(true);
    expect(isTooFewFor('70000', 7, '30000', 95)).toBe(false);
    expect(isTooFewFor('70000', 5, '30000', 80)).toBe(false);
    expect(isTooFewFor('0', 5, '30000', 95)).toBeNull();
});

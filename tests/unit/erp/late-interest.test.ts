/**
 * Late interest between businesses (Inflect Business P31): every expected
 * figure below is worked out by hand in its comment, from the rule's own
 * words: main refinancing rate on 1 January or 1 July + 8 points, 1/360 a
 * day, each half-year rounded once to the cent.
 */
import {
    collectionCostMinor, halfYearOf, halfYearsWithoutRate, LATE_INTEREST_RATES, lateInterest, rateHundredths, type LateInterestInput,
} from '@/lib/erp/late-interest';

const claim = (over: Partial<LateInterestInput>) =>
    lateInterest({ owedMinor: 100_000, currency: 'EUR', dueDay: '2026-06-20', asOfDay: '2026-07-20', rates: LATE_INTEREST_RATES, ...over });

describe('a debt late across a half-year', () => {
    it('counts each day at the rate of its own half-year', () => {
        // Due 20 June, paid 20 July: 21 to 30 June is 10 days, 1 to 20 July is 20.
        // 1 000.00 x 10.15 % x 10 / 360 = 2.8194 -> 2.82
        // 1 000.00 x 10.40 % x 20 / 360 = 5.7777 -> 5.78
        const r = claim({});
        expect(r.outcome).toBe('CALCULATED');
        expect(r.daysLate).toBe(30);
        expect(r.segments.map((s) => [s.halfYear, s.fromDay, s.toDay, s.days, s.mainRate, s.yearlyRate, s.amountMinor])).toEqual([
            ['2026-01-01', '2026-06-21', '2026-06-30', 10, '2.15', '10.15', 282],
            ['2026-07-01', '2026-07-01', '2026-07-20', 20, '2.40', '10.40', 578],
        ]);
        expect(r.totalMinor).toBe(860);
        expect(collectionCostMinor(r)).toBe(4000);
    });

    it('is the same when the payment that ended it is named', () => {
        const paid = claim({ payments: [{ day: '2026-07-20', amountMinor: 100_000 }], asOfDay: '2026-12-31' });
        expect([paid.daysLate, paid.totalMinor]).toEqual([30, 860]);
    });

    it('takes the third rate from 1 January 2027', () => {
        // Due 31 December 2026: 1 to 9 January is 9 days at 10.90 %: 1 000 x 0.109 x 9 / 360 = 2.725 -> 2.73 (half up)
        const r = claim({ dueDay: '2026-12-31', asOfDay: '2027-01-09' });
        expect(r.segments.map((s) => [s.yearlyRate, s.days, s.amountMinor])).toEqual([['10.90', 9, 273]]);
    });
});

describe('the days around the due day', () => {
    it('owes nothing on the due day and one day the day after', () => {
        expect(claim({ asOfDay: '2026-06-20' })).toMatchObject({ outcome: 'NOT_LATE', daysLate: 0, totalMinor: 0 });
        expect(collectionCostMinor(claim({ asOfDay: '2026-06-20' }))).toBe(0);
        expect(claim({ asOfDay: '2026-06-01' })).toMatchObject({ outcome: 'NOT_LATE', daysLate: 0 });
        // 1 000 x 10.15 % / 360 = 0.2819 -> 0.28
        expect(claim({ asOfDay: '2026-06-21' })).toMatchObject({ outcome: 'CALCULATED', daysLate: 1, totalMinor: 28 });
    });

    it('owes nothing when it was paid by the due day, and nothing on nothing', () => {
        expect(claim({ payments: [{ day: '2026-06-20', amountMinor: 100_000 }] })).toMatchObject({ outcome: 'NOT_LATE', totalMinor: 0 });
        expect(claim({ owedMinor: 0 })).toMatchObject({ outcome: 'NOT_LATE', daysLate: 0, totalMinor: 0 });
    });
});

describe('part payments', () => {
    it('counts the days before each on what was owed then, and rounds the half-year once', () => {
        // Due 10 July. 400.00 on 20 July, 100.00 on 30 July, asked on 9 August.
        // 10 days on 1 000.00, 10 on 600.00, 10 on 500.00 = 21 000.00 euro-days
        // 21 000 x 10.40 % / 360 = 6.0666 -> 6.07; rounded part by part it would be 2.89 + 1.73 + 1.44 = 6.06
        const r = claim({
            dueDay: '2026-07-10', asOfDay: '2026-08-09',
            payments: [{ day: '2026-07-30', amountMinor: 10_000 }, { day: '2026-07-20', amountMinor: 40_000 }],
        });
        expect(r.segments[0].parts).toEqual([
            { fromDay: '2026-07-11', toDay: '2026-07-20', days: 10, owedMinor: 100_000 },
            { fromDay: '2026-07-21', toDay: '2026-07-30', days: 10, owedMinor: 60_000 },
            { fromDay: '2026-07-31', toDay: '2026-08-09', days: 10, owedMinor: 50_000 },
        ]);
        expect(r.totalMinor).toBe(607);
    });

    it('carries a payment made before the due day or in an earlier half-year', () => {
        // 500.00 left from the start: 10 days at 10.15 % = 1.4097 -> 1.41; 20 at 10.40 % = 2.8888 -> 2.89
        expect(claim({ payments: [{ day: '2026-06-01', amountMinor: 50_000 }] }).totalMinor).toBe(141 + 289);
        // 500.00 paid on 30 June: June in full (2.82), July on half (2.89)
        expect(claim({ payments: [{ day: '2026-06-30', amountMinor: 50_000 }] }).totalMinor).toBe(282 + 289);
    });

    it('takes two payments on one day together', () => {
        const r = claim({ payments: [{ day: '2026-06-30', amountMinor: 25_000 }, { day: '2026-06-30', amountMinor: 25_000 }] });
        expect(r.totalMinor).toBe(282 + 289);
        expect(r.segments.flatMap((s) => s.parts)).toHaveLength(2);
    });
});

describe('what it refuses to guess', () => {
    it('names the half-year without a rate and gives no total', () => {
        const r = claim({ dueDay: '2027-06-20', asOfDay: '2027-07-20' });
        expect(r.outcome).toBe('RATE_MISSING');
        expect(r.missingHalfYears).toEqual(['2027-07-01']);
        expect(r.totalMinor).toBeNull();
        expect(r.segments.map((s) => s.halfYear)).toEqual(['2027-01-01']);
        expect(r.daysLate).toBe(30);
        expect(r.daysNotCalculated).toBe(0);
    });

    it('asks for no rate of a half-year in which nothing was owed any more', () => {
        expect(claim({ dueDay: '2027-06-20', asOfDay: '2028-02-01', payments: [{ day: '2027-06-25', amountMinor: 100_000 }] })).toMatchObject({
            outcome: 'CALCULATED', missingHalfYears: [], daysLate: 5,
        });
    });

    it('takes a rate the workspace recorded', () => {
        const rates = [...LATE_INTEREST_RATES, { fromDay: '2027-07-01', mainRate: '3', source: 'https://www.ecb.europa.eu/x', readOn: '2027-07-02' }];
        // 10 days at 10.90 % = 3.0277 -> 3.03; 20 at 11.00 % = 6.1111 -> 6.11
        expect(claim({ dueDay: '2027-06-20', asOfDay: '2027-07-20', rates }).totalMinor).toBe(303 + 611);
    });

    it('gives no interest and no cost in another currency', () => {
        const r = claim({ currency: 'USD' });
        expect(r).toMatchObject({ outcome: 'NOT_IN_EURO', daysLate: 30, totalMinor: null, segments: [] });
        expect(collectionCostMinor(r)).toBeNull();
    });

    it('leaves out the days before 2026 and says how many', () => {
        // Due 21 December 2025: 10 late days in 2025, then 1 to 10 January: 1 000 x 10.15 % x 10 / 360 = 2.82
        expect(claim({ dueDay: '2025-12-21', asOfDay: '2026-01-10' })).toMatchObject({ outcome: 'CALCULATED', daysLate: 20, daysNotCalculated: 10, totalMinor: 282 });
        expect(claim({ dueDay: '2025-12-21', asOfDay: '2025-12-31' })).toMatchObject({ outcome: 'CALCULATED', daysLate: 10, daysNotCalculated: 10, totalMinor: 0 });
    });
});

it('counts 29 February of a leap year', () => {
    const rates = [{ fromDay: '2028-01-01', mainRate: '2.00', source: 'https://www.ecb.europa.eu/x', readOn: '2028-01-03' }];
    // Due 27 February, asked on 1 March: 28 and 29 February and 1 March. 1 000 x 10 % x 3 / 360 = 0.8333 -> 0.83
    expect(claim({ dueDay: '2028-02-27', asOfDay: '2028-03-01', rates })).toMatchObject({ daysLate: 3, totalMinor: 83 });
});

it('stays exact on the largest amount the books hold', () => {
    // 20 000 000.00 x 10.40 % x 184 / 360 = 1 063 111.1111
    expect(claim({ owedMinor: 2_000_000_000, dueDay: '2026-06-30', asOfDay: '2026-12-31' }).totalMinor).toBe(106_311_111);
});

it('reads a rate and a half-year, and nothing else', () => {
    expect(['2.15', '2.4', '2', '0', '0.25', '12.5'].map(rateHundredths)).toEqual([215, 240, 200, 0, 25, 1250]);
    expect(['', '02', '2.155', '-1', '100', '2,15', 2.15, null].map(rateHundredths)).toEqual(Array(8).fill(null));
    expect(['2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31'].map(halfYearOf)).toEqual(['2026-01-01', '2026-01-01', '2026-07-01', '2026-07-01']);
});

it('names the half-years begun without a rate, and none that has not begun', () => {
    expect(halfYearsWithoutRate(LATE_INTEREST_RATES, '2027-06-30')).toEqual([]);
    expect(halfYearsWithoutRate(LATE_INTEREST_RATES, '2028-01-01')).toEqual(['2027-07-01', '2028-01-01']);
    expect(halfYearsWithoutRate([...LATE_INTEREST_RATES, { fromDay: '2027-07-01' }], '2028-06-30')).toEqual(['2028-01-01']);
});

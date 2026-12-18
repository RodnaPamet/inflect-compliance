/**
 * Working days in Bulgaria (Infleqt Audit 4Ud, decision 114).
 */
import {
    WORKING_DAYS_SPAN_CAP_DAYS,
    addCalendarDays,
    bulgarianHolidays,
    isWorkingDay,
    orthodoxEaster,
    workingDaysBetween,
} from '@/lib/working-days';

describe('orthodoxEaster', () => {
    it.each([
        [2021, '2021-05-02'],
        [2022, '2022-04-24'],
        [2023, '2023-04-16'],
        [2024, '2024-05-05'],
        [2025, '2025-04-20'],
        [2026, '2026-04-12'],
        [2027, '2027-05-02'],
    ])('%i is %s', (year, day) => {
        expect(orthodoxEaster(year)).toBe(day);
    });

    it('refuses a year outside 1900-2099', () => {
        expect(() => orthodoxEaster(1899)).toThrow(RangeError);
        expect(() => orthodoxEaster(2100)).toThrow(RangeError);
    });
});

describe('bulgarianHolidays', () => {
    it('holds the fixed holidays and Good Friday to Easter Monday', () => {
        const h = bulgarianHolidays(2026);
        for (const d of [
            '2026-01-01',
            '2026-03-03',
            '2026-04-10',
            '2026-04-11',
            '2026-04-12',
            '2026-04-13',
            '2026-05-01',
            '2026-05-06',
            '2026-05-24',
            '2026-09-06',
            '2026-09-22',
            '2026-12-24',
            '2026-12-25',
            '2026-12-26',
        ]) {
            expect(h.has(d)).toBe(true);
        }
    });

    it('carries a fixed holiday on a weekend to the next working day', () => {
        // 24 May 2026 is a Sunday; 6 September 2026 is a Sunday.
        expect(bulgarianHolidays(2026).has('2026-05-25')).toBe(true);
        expect(bulgarianHolidays(2026).has('2026-09-07')).toBe(true);
        // 3 March 2024 was a Sunday.
        expect(bulgarianHolidays(2024).has('2024-03-04')).toBe(true);
    });

    it('carries Christmas one working day per weekend day', () => {
        // 2021: 24 Fri, 25 Sat, 26 Sun -> 27 and 28 off.
        const h21 = bulgarianHolidays(2021);
        expect(h21.has('2021-12-27')).toBe(true);
        expect(h21.has('2021-12-28')).toBe(true);
        expect(h21.has('2021-12-29')).toBe(false);
        // 2022: 24 Sat, 25 Sun, 26 Mon -> 27 and 28 off.
        const h22 = bulgarianHolidays(2022);
        expect(h22.has('2022-12-27')).toBe(true);
        expect(h22.has('2022-12-28')).toBe(true);
        expect(h22.has('2022-12-29')).toBe(false);
    });

    it('carries past a day already off', () => {
        // 2021: 1 May was Holy Saturday and 2 May Easter Sunday; Easter Monday
        // (3 May) was already off, so 1 May was carried to Tuesday 4 May.
        const h = bulgarianHolidays(2021);
        expect(h.has('2021-05-03')).toBe(true);
        expect(h.has('2021-05-04')).toBe(true);
    });

    it('does not carry Easter', () => {
        // Easter Sunday 2026 is 12 April; Easter Monday is already off and
        // nothing more is added after it.
        expect(bulgarianHolidays(2026).has('2026-04-14')).toBe(false);
    });
});

describe('isWorkingDay', () => {
    it('is false on weekends and holidays, true on an ordinary weekday', () => {
        expect(isWorkingDay('2026-12-19')).toBe(false); // Saturday
        expect(isWorkingDay('2026-12-20')).toBe(false); // Sunday
        expect(isWorkingDay('2026-12-24')).toBe(false); // Christmas Eve, Thursday
        expect(isWorkingDay('2026-12-21')).toBe(true); // Monday
    });

    it('refuses a string that is not a calendar day', () => {
        expect(() => isWorkingDay('2026-02-30')).toThrow(RangeError);
        expect(() => isWorkingDay('tomorrow')).toThrow(RangeError);
    });
});

describe('workingDaysBetween', () => {
    it('is 0 for the same day', () => {
        expect(workingDaysBetween('2026-12-18', '2026-12-18')).toBe(0);
    });

    it('counts the working days after today up to and including the due day', () => {
        // Friday 18 Dec to Monday 21 Dec: the weekend does not count.
        expect(workingDaysBetween('2026-12-18', '2026-12-21')).toBe(1);
        // Monday 21 to Monday 28 Dec 2026: 24-26 are holidays; 26 Dec is a
        // Saturday and 27 a Sunday, so 28 Dec is carried and is off too.
        expect(bulgarianHolidays(2026).has('2026-12-28')).toBe(true);
        expect(workingDaysBetween('2026-12-21', '2026-12-29')).toBe(3); // 22, 23, 29
    });

    it('is negative when the due day has passed', () => {
        expect(workingDaysBetween('2026-12-21', '2026-12-18')).toBe(-1);
        expect(workingDaysBetween('2026-12-22', '2026-12-18')).toBe(-2);
    });

    it('is 0 when only non-working days lie between', () => {
        // Due Saturday, today Friday: no working day left.
        expect(workingDaysBetween('2026-12-18', '2026-12-19')).toBe(0);
        // Due Saturday, today Sunday: late, but by no working day.
        expect(Object.is(workingDaysBetween('2026-12-20', '2026-12-19'), 0)).toBe(true);
    });

    it('caps a very long span', () => {
        const far = addCalendarDays('2000-01-01', WORKING_DAYS_SPAN_CAP_DAYS + 500);
        const capped = workingDaysBetween('2000-01-01', far);
        expect(capped).toBe(workingDaysBetween('2000-01-01', addCalendarDays('2000-01-01', WORKING_DAYS_SPAN_CAP_DAYS)));
    });
});

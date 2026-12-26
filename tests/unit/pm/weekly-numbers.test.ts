/**
 * The arithmetic of the module's weekly numbers (Islestone module 9.1): the week counted
 * and how far a forecast was off.
 */
import { fromEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { forecastMisses, lastWholeWeek, medianOf } from '@/app-layer/domain/pm/weekly-numbers';


describe('the week counted', () => {
    it.each([
        ['early on a Monday', '2031-03-24T00:00:00.000Z', '2031-03-17'],
        ['when the job runs', '2031-03-24T04:45:00.000Z', '2031-03-17'],
        ['later in the week, by hand', '2031-03-27T12:00:00.000Z', '2031-03-17'],
        ['on the Sunday, whose week is not over', '2031-03-30T23:59:59.999Z', '2031-03-17'],
        ['over a new year', '2027-01-04T04:45:00.000Z', '2026-12-28'],
    ])('is the last whole one, %s', (_when, now, monday) => {
        const week = lastWholeWeek(new Date(now));
        expect(fromEpochDay(week.monday)).toBe(monday);
        expect(week.sunday - week.monday).toBe(6);
        expect(week.from.toISOString()).toBe(`${monday}T00:00:00.000Z`);
        expect(week.to.getTime() - week.from.getTime()).toBe(7 * 86_400_000);
    });
});

describe('how far forecasts were off', () => {
    const week = lastWholeWeek(new Date('2031-03-24T04:45:00.000Z'));
    const at = (d: number, beyond = false) => ({ day: d, beyond });
    const said = (p50: number, beyond = false) => ({ p50: at(p50, beyond), p85: at(p50 + 3), p95: at(p50 + 5) });

    it('compares what happened in the week with the day as likely as not, early and late alike', () => {
        expect(
            forecastMisses(
                [
                    { origin: week.monday - 14, likely: said(week.monday + 4), actual: week.monday + 1 },
                    { origin: week.monday - 14, likely: said(week.monday - 2), actual: week.sunday },
                    { origin: week.monday, likely: said(week.monday + 2), actual: week.monday + 2 },
                ],
                week,
            ),
        ).toEqual([3, 8, 0]);
    });

    it('leaves out what came before or after the week, what has not come, and a forecast that named no day', () => {
        const likely = said(week.monday);
        expect(
            forecastMisses(
                [
                    { origin: week.monday - 14, likely, actual: week.monday - 1 },
                    { origin: week.monday - 14, likely, actual: week.sunday + 1 },
                    { origin: week.monday - 14, likely, actual: null },
                    { origin: week.monday - 14, likely: null, actual: week.monday },
                    { origin: week.monday - 14, likely: said(week.monday + 700, true), actual: week.monday },
                ],
                week,
            ),
        ).toEqual([]);
    });

    it('takes the middle one, so that one wild miss does not move it', () => {
        expect(medianOf([])).toBeNull();
        expect(medianOf([2])).toBe(2);
        expect(medianOf([1, 90, 0])).toBe(1);
        expect(medianOf([4, 1, 2, 1])).toBe(1.5);
    });
});

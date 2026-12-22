/**
 * When a review step's pending reviewers are reminded (Islestone module A13c;
 * Islestone's `reviewDueWindow`, its owner decision 161, same licensor).
 */
import { compileCalendar, epochDayToDate, toEpochDay, workingDaysAfter } from '@/app-layer/domain/pm/schedule/calendar';
import { reviewDueWindowOn } from '@/app-layer/domain/pm/work-item-due';

const at = (day: string) => new Date(`${day}T00:00:00Z`);

/** The window of a step due on `due`, seen on `today`, on a Monday to Friday week with these holidays. */
function windowOn(due: string, today: string, holidays: string[] = []) {
    const calendar = compileCalendar({ id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays: holidays.map((h) => toEpochDay(h)) });
    return reviewDueWindowOn(at(due), at(today), epochDayToDate(workingDaysAfter(calendar, toEpochDay(today), 1)));
}

describe('the review reminder’s windows', () => {
    // 10 March 2031 is a Monday.
    it.each([
        ['the due day', '2031-03-10', '2031-03-10', [], 'TODAY'],
        ['the working day before', '2031-03-11', '2031-03-10', [], 'NEXT'],
        ['Friday, for a step due on Monday', '2031-03-17', '2031-03-14', [], 'NEXT'],
        ['Monday, for a step due on Wednesday with Tuesday off', '2031-03-12', '2031-03-10', ['2031-03-11'], 'NEXT'],
        ['two working days before', '2031-03-12', '2031-03-10', [], null],
        ['a holiday, for a step due on the next calendar day but one', '2031-03-13', '2031-03-11', ['2031-03-11'], null],
        ['the day after', '2031-03-10', '2031-03-11', [], 'OVERDUE'],
        ['a month after', '2031-02-10', '2031-03-10', [], 'OVERDUE'],
    ])('%s', (_when, due, today, holidays, window) => {
        expect(windowOn(due, today, holidays)).toBe(window);
    });
});

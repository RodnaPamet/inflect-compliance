/**
 * When automation rules on a date and on a schedule fire (Islestone module
 * A36a), without a database: the schedule a rule keeps, the dates a night's
 * sweep covers, a recurring rule's times (clock changes in both hemispheres, an
 * offset of three quarters of an hour, never twice a day, the times missed), and
 * how a sweep's fires are spread over the hours.
 *
 * Adapted from Islestone (`tests/unit/automation/schedules.test.ts`), same
 * licensor.
 */
import fc from 'fast-check';

import { dateFire, datesFiringBy, firesOnDay, latestMissedFire, nextRecurringFire, RECURRING_CATCH_UP_MS, type ScheduleCalendar } from '@/app-layer/domain/pm/automation-schedule';
import { compileCalendar, defaultCalendar, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { fireDueAt } from '@/app-layer/usecases/pm/automation-schedule';
import { DATE_TRIGGERS, parseScheduleConfig, scheduleKindFor, type RecurringSchedule } from '@/lib/pm/automation/schedule';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const on = (timeZone: string, compiled = defaultCalendar()): ScheduleCalendar => ({ timeZone, compiled });
const daily = (time: string): RecurringSchedule => ({ kind: 'RECURRING', frequency: 'DAILY', time });
const next = (schedule: RecurringSchedule, calendar: ScheduleCalendar, after: string | Date) => nextRecurringFire(schedule, calendar, new Date(after))!;

/** What the clock in a zone reads at an instant, `YYYY-MM-DD HH:MM`. */
function local(timeZone: string, d: Date): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
    const p = (t: string) => parts.find((x) => x.type === t)!.value;
    return `${p('year')}-${p('month')}-${p('day')} ${p('hour')}:${p('minute')}`;
}

describe('the schedule a rule keeps', () => {
    const recurring = (over: Record<string, unknown>) => ({ kind: 'RECURRING', frequency: 'DAILY', time: '09:00', ...over });

    it('is days from a date, or a day and a quarter hour, and nothing besides', () => {
        const good = [
            { kind: 'DATE', offsetDays: -3 },
            recurring({ time: '23:45' }),
            recurring({ frequency: 'WORKING_DAYS' }),
            recurring({ frequency: 'WEEKLY', weekdays: [1, 5] }),
            recurring({ frequency: 'MONTHLY', dayOfMonth: 28 }),
            recurring({ frequency: 'MONTHLY', dayOfMonth: 'LAST' }),
        ];
        expect(good.map(parseScheduleConfig)).toEqual(good);
        const bad = [
            null,
            { kind: 'DATE' },
            { kind: 'DATE', offsetDays: 366 },
            { kind: 'DATE', offsetDays: 1.5 },
            { kind: 'DATE', offsetDays: 0, time: '09:00' },
            ...['09:10', '24:00', '9:00', '09:00:00', '23:59'].map((time) => recurring({ time })),
            recurring({ frequency: 'HOURLY' }),
            recurring({ weekdays: [1] }),
            recurring({ frequency: 'WEEKLY' }),
            recurring({ frequency: 'WEEKLY', weekdays: [] }),
            recurring({ frequency: 'WEEKLY', weekdays: [1, 1] }),
            recurring({ frequency: 'WEEKLY', weekdays: [8] }),
            recurring({ frequency: 'MONTHLY' }),
            recurring({ frequency: 'MONTHLY', dayOfMonth: 29 }),
        ];
        expect(bad.filter((s) => parseScheduleConfig(s) !== null)).toEqual([]);
    });

    it("is of its trigger's kind", () => {
        expect([...DATE_TRIGGERS]).toEqual(['WORK_ITEM_DUE', 'CYCLE_STARTED', 'MILESTONE_DUE']);
        expect(['WORK_ITEM_DUE', 'RULE_SCHEDULE_FIRED', 'COMMENT_ADDED'].map(scheduleKindFor)).toEqual(['DATE', 'RECURRING', null]);
    });
});

describe("a night's dates", () => {
    const today = toEpochDay('2027-03-10');

    it('are those that fire today, and those that fired yesterday', () => {
        expect(datesFiringBy(today, 0)).toEqual({ from: today - 1, to: today });
        expect(datesFiringBy(today, -2)).toEqual({ from: today + 1, to: today + 2 });
        expect(datesFiringBy(today, 1)).toEqual({ from: today - 2, to: today - 1 });
        expect(dateFire('w1', new Date('2027-03-12T00:00:00Z'), -2)).toEqual({ stableKey: 'w1:2027-03-12', data: { date: '2027-03-12', offsetDays: -2, fireDay: '2027-03-10' } });
    });

    it('hold every date on exactly two nights: its own, and the one after', () => {
        fc.assert(
            fc.property(fc.integer({ min: 0, max: 40_000 }), fc.integer({ min: -365, max: 365 }), (date, offset) => {
                const fire = date + offset;
                const nights = [-3, -2, -1, 0, 1, 2, 3].filter((n) => {
                    const { from, to } = datesFiringBy(fire + n, offset);
                    return from <= date && date <= to;
                });
                expect(nights).toEqual([0, 1]);
            }),
        );
    });
});

describe("a recurring rule's times", () => {
    it("are its calendar's own clock's, each after the last", () => {
        const at = next(daily('09:00'), on('Europe/Sofia'), '2027-01-15T12:00:00Z');
        expect(at.toISOString()).toBe('2027-01-16T07:00:00.000Z');
        expect(next(daily('09:00'), on('Europe/Sofia'), at).toISOString()).toBe('2027-01-17T07:00:00.000Z');
        expect(next(daily('09:00'), on('Pacific/Chatham'), '2027-05-31T12:00:00Z').toISOString()).toBe('2027-05-31T20:15:00.000Z');
    });

    it('move past an hour a clock change skips, and take the first of one that comes twice', () => {
        const gap = (zone: string, time: string, after: string) => local(zone, next(daily(time), on(zone), after));
        expect(gap('Europe/Sofia', '03:30', '2027-03-27T12:00:00Z')).toBe('2027-03-28 04:00');
        expect(gap('America/New_York', '02:15', '2027-03-13T12:00:00Z')).toBe('2027-03-14 03:00');
        expect(gap('Australia/Sydney', '02:45', '2027-10-02T00:00:00Z')).toBe('2027-10-03 03:00');
        const first = next(daily('03:30'), on('Europe/Sofia'), '2027-10-30T12:00:00Z');
        expect(first.toISOString()).toBe('2027-10-31T00:30:00.000Z');
        expect(next(daily('03:30'), on('Europe/Sofia'), first).toISOString()).toBe('2027-11-01T01:30:00.000Z');
    });

    it("are on the calendar's working days, the weekdays named, or the month's day", () => {
        const calendar = compileCalendar({ id: 'c', workingWeekdays: [1, 2, 3, 4, 5], holidays: [toEpochDay('2027-03-03')] });
        const working: RecurringSchedule = { kind: 'RECURRING', frequency: 'WORKING_DAYS', time: '09:00' };
        expect(['2027-03-03', '2027-03-06', '2027-03-04'].map((d) => firesOnDay(working, calendar, toEpochDay(d)))).toEqual([false, false, true]);
        expect(next(working, on('UTC', calendar), '2027-03-02T10:00:00Z').toISOString()).toBe('2027-03-04T09:00:00.000Z');
        expect(next({ kind: 'RECURRING', frequency: 'MONTHLY', time: '18:00', dayOfMonth: 'LAST' }, on('UTC'), '2027-02-01T00:00:00Z').toISOString()).toBe('2027-02-28T18:00:00.000Z');
        expect(next({ kind: 'RECURRING', frequency: 'WEEKLY', time: '07:15', weekdays: [7] }, on('UTC'), '2027-03-01T00:00:00Z').toISOString()).toBe('2027-03-07T07:15:00.000Z');
    });

    const zones = fc.constantFrom('UTC', 'Europe/Sofia', 'America/New_York', 'Australia/Sydney', 'Pacific/Chatham');
    const recurring = fc.constant('RECURRING' as const);
    const schedules: fc.Arbitrary<RecurringSchedule> = fc.oneof(
        fc.record({ kind: recurring, frequency: fc.constant('DAILY' as const), time: fc.constantFrom('00:00', '01:45', '02:30', '03:00', '09:15', '23:45') }),
        fc.record({ kind: recurring, frequency: fc.constant('WORKING_DAYS' as const), time: fc.constantFrom('02:15', '08:00', '17:30') }),
        fc.record({ kind: recurring, frequency: fc.constant('WEEKLY' as const), time: fc.constantFrom('02:45', '12:00'), weekdays: fc.uniqueArray(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 7 }) }),
        fc.record({ kind: recurring, frequency: fc.constant('MONTHLY' as const), time: fc.constantFrom('03:30', '22:00'), dayOfMonth: fc.oneof(fc.integer({ min: 1, max: 28 }), fc.constant('LAST' as const)) }),
    );
    const instants = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2030, 0, 1) }).map((t) => new Date(t));

    it('come at most once a day, on a quarter hour, with none passed over', () => {
        fc.assert(
            fc.property(schedules, zones, instants, (schedule, zone, after) => {
                const calendar = on(zone);
                const a = next(schedule, calendar, after);
                const b = next(schedule, calendar, a);
                expect(a.getTime()).toBeGreaterThan(after.getTime());
                expect(a.getTime() % (15 * 60_000)).toBe(0);
                expect(local(zone, b).slice(0, 10) > local(zone, a).slice(0, 10)).toBe(true);
                expect(next(schedule, calendar, new Date(a.getTime() - 1))).toEqual(a);
            }),
            { numRuns: 200 },
        );
    });

    it('when missed are made up by the latest, unless it is a day old', () => {
        fc.assert(
            fc.property(schedules, zones, instants, fc.integer({ min: 0, max: 5 * 24 * 60 }), (schedule, zone, start, minutesLater) => {
                const calendar = on(zone);
                const due = next(schedule, calendar, start);
                const now = new Date(due.getTime() + minutesLater * 60_000);
                const oldest = Math.max(due.getTime(), now.getTime() - RECURRING_CATCH_UP_MS);
                const missed = latestMissedFire(schedule, calendar, due, now);
                // Nothing made up: the first time since the oldest that counts is still to come.
                expect(next(schedule, calendar, missed ?? new Date(oldest - 1)).getTime()).toBeGreaterThan(now.getTime());
                expect(missed === null || (missed.getTime() >= oldest && missed.getTime() <= now.getTime())).toBe(true);
            }),
            { numRuns: 200 },
        );
        const nine = new Date('2027-04-01T09:00:00Z');
        const missedBy = (ms: number) => latestMissedFire(daily('09:00'), on('UTC'), nine, new Date(nine.getTime() + ms))?.toISOString();
        expect([missedBy(-1), missedBy(0), missedBy(3 * DAY + HOUR)]).toEqual([undefined, '2027-04-01T09:00:00.000Z', '2027-04-04T09:00:00.000Z']);
    });
});

describe("a sweep's fires", () => {
    it("wait whole hours past the rule's share of one, or the workspace's", () => {
        const now = new Date('2027-03-10T00:20:00Z');
        const hours = (ofRule: number, ofWorkspace: number) => ((fireDueAt(ofRule, ofWorkspace, { rule: 4, workspace: 10 }, now)?.getTime() ?? now.getTime()) - now.getTime()) / HOUR;
        expect([hours(0, 0), hours(3, 9), hours(4, 4), hours(0, 10), hours(8, 10)]).toEqual([0, 0, 1, 1, 2]);
        expect(fireDueAt(0, 0, { rule: 4, workspace: 10 }, now)).toBeNull();
    });
});

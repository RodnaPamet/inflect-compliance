/**
 * When a task's reminder is sent (Inflect Business P05.3).
 *
 * The schedule is pure, so every case states its clock. Europe/Sofia is UTC+2
 * in winter and UTC+3 in summer; it springs forward on 2027-03-28 at 03:00
 * local (01:00 UTC) and falls back on 2026-10-25 at 04:00 local (01:00 UTC).
 */
import type { TaskDeadline } from '@/lib/tasks/deadline';
import {
    DEFAULT_REMINDER_PREFERENCE,
    DEFAULT_REMINDER_TIME_ZONE,
    deadlineInstant,
    dispatchDecision,
    isInQuietHours,
    planReminder,
    quietHoursOf,
    quietWindowAround,
    reminderNoticeKind,
    wallMinuteOf,
    type ReminderPreference,
} from '@/lib/tasks/reminder-schedule';

const SOFIA = 'Europe/Sofia';
const date = (on: string, timeZone = SOFIA): TaskDeadline => ({ kind: 'DATE', on, timeZone });
const time = (iso: string, timeZone = SOFIA): TaskDeadline => ({ kind: 'TIME', at: new Date(iso), timeZone });
const at = (iso: string) => new Date(iso);
const quiet = (startMinute: number, endMinute: number, timeZone = SOFIA): ReminderPreference => ({
    timeZone,
    quietHours: { startMinute, endMinute },
});
const fireAt = (plan: ReturnType<typeof planReminder>) => {
    if ('skip' in plan) throw new Error(`expected a time, got skip ${plan.skip}`);
    return plan.fireAt.toISOString();
};

describe('the default', () => {
    it('is Europe/Sofia with no quiet hours', () => {
        expect(DEFAULT_REMINDER_TIME_ZONE).toBe('Europe/Sofia');
        expect(DEFAULT_REMINDER_PREFERENCE).toEqual({ timeZone: 'Europe/Sofia', quietHours: null });
    });
});

describe('an all-day deadline', () => {
    it('is reminded at 09:00 on its day in the person’s zone', () => {
        expect(fireAt(planReminder(date('2026-12-15'), DEFAULT_REMINDER_PREFERENCE, at('2026-12-10T08:00:00Z')))).toBe(
            '2026-12-15T07:00:00.000Z',
        );
    });

    it('falls due at the last instant of its day in its own zone', () => {
        expect(deadlineInstant(date('2026-12-15')).toISOString()).toBe('2026-12-15T21:59:59.999Z');
    });

    it('is reminded no later than an hour before its day ends where it is due', () => {
        // 09:00 in Los Angeles is 17:00 UTC; the day ends in Tokyo at 14:59:59.999 UTC.
        const plan = planReminder(
            date('2026-12-15', 'Asia/Tokyo'),
            { timeZone: 'America/Los_Angeles', quietHours: null },
            at('2026-12-10T00:00:00Z'),
        );
        expect(fireAt(plan)).toBe('2026-12-15T13:59:59.999Z');
    });

    it('set on the day itself after 09:00 is reminded at once, and says today', () => {
        const now = at('2026-12-15T12:00:00Z');
        expect(fireAt(planReminder(date('2026-12-15'), DEFAULT_REMINDER_PREFERENCE, now))).toBe(now.toISOString());
        expect(dispatchDecision(date('2026-12-15'), DEFAULT_REMINDER_PREFERENCE, now)).toEqual({ send: 'TASK_DUE_TODAY' });
    });

    it('is never reminded once its day has ended', () => {
        expect(planReminder(date('2026-12-15'), DEFAULT_REMINDER_PREFERENCE, at('2026-12-15T22:00:00Z'))).toEqual({
            skip: 'DEADLINE_PASSED',
        });
        expect(dispatchDecision(date('2026-12-15'), DEFAULT_REMINDER_PREFERENCE, at('2026-12-16T07:00:00Z'))).toEqual({
            skip: 'DEADLINE_PASSED',
        });
    });
});

describe('a timed deadline', () => {
    it('is reminded an hour before it', () => {
        expect(fireAt(planReminder(time('2026-12-15T14:00:00Z'), DEFAULT_REMINDER_PREFERENCE, at('2026-12-01T00:00:00Z')))).toBe(
            '2026-12-15T13:00:00.000Z',
        );
    });

    it('set inside the last hour is reminded at once', () => {
        const now = at('2026-12-15T13:30:00Z');
        expect(fireAt(planReminder(time('2026-12-15T14:00:00Z'), DEFAULT_REMINDER_PREFERENCE, now))).toBe(now.toISOString());
    });

    it('is never reminded after it has passed', () => {
        expect(planReminder(time('2026-12-15T14:00:00Z'), DEFAULT_REMINDER_PREFERENCE, at('2026-12-15T14:00:00Z'))).toEqual({
            skip: 'DEADLINE_PASSED',
        });
    });
});

describe('across the spring-forward night (2027-03-28)', () => {
    it('reminds an all-day deadline at 09:00 summer time', () => {
        expect(fireAt(planReminder(date('2027-03-28'), DEFAULT_REMINDER_PREFERENCE, at('2027-03-20T00:00:00Z')))).toBe(
            '2027-03-28T06:00:00.000Z',
        );
        expect(deadlineInstant(date('2027-03-28')).toISOString()).toBe('2027-03-28T20:59:59.999Z');
    });

    it('keeps "an hour before" an hour of real time over the gap', () => {
        // 05:00 summer time is 02:00 UTC; an hour before is 01:00 UTC, which
        // reads 04:00 on the clock that has just jumped from 03:00.
        const plan = planReminder(time('2027-03-28T02:00:00Z'), DEFAULT_REMINDER_PREFERENCE, at('2027-03-27T12:00:00Z'));
        expect(fireAt(plan)).toBe('2027-03-28T01:00:00.000Z');
        expect(wallMinuteOf(new Date(fireAt(plan)), SOFIA)).toBe(4 * 60);
    });

    it('ends quiet hours at 07:00 summer time', () => {
        const pref = quiet(22 * 60, 7 * 60);
        // 07:30 summer time is 04:30 UTC; the reminder at 06:30 is inside quiet hours.
        expect(fireAt(planReminder(time('2027-03-28T04:30:00Z'), pref, at('2027-03-27T12:00:00Z')))).toBe(
            '2027-03-28T04:00:00.000Z',
        );
    });
});

describe('across the fall-back night (2026-10-25)', () => {
    it('reminds an all-day deadline at 09:00 winter time', () => {
        expect(fireAt(planReminder(date('2026-10-25'), DEFAULT_REMINDER_PREFERENCE, at('2026-10-20T00:00:00Z')))).toBe(
            '2026-10-25T07:00:00.000Z',
        );
        // That day is 25 hours long: it began at 21:00 UTC on the 24th (summer time) and ends at 22:00 UTC.
        expect(deadlineInstant(date('2026-10-25')).toISOString()).toBe('2026-10-25T21:59:59.999Z');
    });

    it('keeps "an hour before" an hour of real time over the repeated hour', () => {
        // 03:30 happens twice; the deadline is the first (summer time, 00:30 UTC).
        const plan = planReminder(time('2026-10-25T00:30:00Z'), DEFAULT_REMINDER_PREFERENCE, at('2026-10-24T12:00:00Z'));
        expect(fireAt(plan)).toBe('2026-10-24T23:30:00.000Z');
    });

    it('ends quiet hours at 07:00 winter time', () => {
        const pref = quiet(22 * 60, 7 * 60);
        // 07:30 winter time is 05:30 UTC.
        expect(fireAt(planReminder(time('2026-10-25T05:30:00Z'), pref, at('2026-10-24T12:00:00Z')))).toBe(
            '2026-10-25T05:00:00.000Z',
        );
        // The window began at 22:00 summer time on the 24th, 19:00 UTC.
        expect(quietWindowAround(at('2026-10-25T02:00:00Z'), pref.quietHours!, SOFIA)).toEqual({
            start: at('2026-10-24T19:00:00Z'),
            end: at('2026-10-25T05:00:00Z'),
        });
    });
});

describe('quiet hours', () => {
    it('read nothing from equal or unset minutes', () => {
        expect(quietHoursOf(null, 420)).toBeNull();
        expect(quietHoursOf(420, 420)).toBeNull();
        expect(quietHoursOf(-1, 420)).toBeNull();
        expect(quietHoursOf(1320, 1440)).toBeNull();
        expect(quietHoursOf(1320, 420)).toEqual({ startMinute: 1320, endMinute: 420 });
    });

    it('include their start and exclude their end, wrapping past midnight', () => {
        const q = { startMinute: 22 * 60, endMinute: 7 * 60 };
        expect(isInQuietHours(at('2026-12-15T20:00:00Z'), q, SOFIA)).toBe(true); // 22:00
        expect(isInQuietHours(at('2026-12-15T19:59:00Z'), q, SOFIA)).toBe(false); // 21:59
        expect(isInQuietHours(at('2026-12-16T04:59:00Z'), q, SOFIA)).toBe(true); // 06:59
        expect(isInQuietHours(at('2026-12-16T05:00:00Z'), q, SOFIA)).toBe(false); // 07:00
        const day = { startMinute: 12 * 60, endMinute: 13 * 60 };
        expect(isInQuietHours(at('2026-12-15T10:30:00Z'), day, SOFIA)).toBe(true); // 12:30
        expect(isInQuietHours(at('2026-12-15T11:00:00Z'), day, SOFIA)).toBe(false); // 13:00
    });

    it('move a 09:00 reminder to their end', () => {
        expect(fireAt(planReminder(date('2026-12-15'), quiet(8 * 60, 10 * 60), at('2026-12-10T00:00:00Z')))).toBe(
            '2026-12-15T08:00:00.000Z',
        );
    });

    it('move a reminder before they begin when they end after the deadline, saying tomorrow', () => {
        // 06:30 local is 04:30 UTC; quiet hours from 22:00 the evening before to 07:00.
        const deadline = time('2026-12-15T04:30:00Z');
        const pref = quiet(22 * 60, 7 * 60);
        const plan = planReminder(deadline, pref, at('2026-12-14T12:00:00Z'));
        expect(fireAt(plan)).toBe('2026-12-14T19:45:00.000Z'); // 21:45 local
        expect(reminderNoticeKind(deadline, new Date(fireAt(plan)), SOFIA)).toBe('TASK_DUE_DAY');
        expect(dispatchDecision(deadline, pref, at('2026-12-14T19:45:00Z'))).toEqual({ send: 'TASK_DUE_DAY' });
    });

    it('decline a reminder that can neither wait for them to end nor come before them', () => {
        expect(planReminder(time('2026-12-15T04:30:00Z'), quiet(22 * 60, 7 * 60), at('2026-12-14T23:00:00Z'))).toEqual({
            skip: 'QUIET_HOURS',
        });
    });

    it('decline rather than send a sentence that would be untrue two days early', () => {
        // Quiet from 00:05 to midnight; a deadline at midnight would be reminded
        // at 23:50 two days before, when neither "today" nor "tomorrow" is true.
        expect(planReminder(time('2026-12-16T22:00:00Z'), quiet(5, 0), at('2026-12-10T00:00:00Z'))).toEqual({
            skip: 'QUIET_HOURS',
        });
    });
});

describe('at dispatch', () => {
    const deadline = time('2026-12-15T14:00:00Z');

    it('waits for a reminder more than a minute away', () => {
        expect(dispatchDecision(deadline, DEFAULT_REMINDER_PREFERENCE, at('2026-12-15T12:00:00Z'))).toEqual({
            wait: at('2026-12-15T13:00:00Z'),
        });
    });

    it('sends a reminder within a minute of its time, and one whose time has passed', () => {
        expect(dispatchDecision(deadline, DEFAULT_REMINDER_PREFERENCE, at('2026-12-15T12:59:30Z'))).toEqual({
            send: 'TASK_DUE_TODAY',
        });
        expect(dispatchDecision(deadline, DEFAULT_REMINDER_PREFERENCE, at('2026-12-15T13:40:00Z'))).toEqual({
            send: 'TASK_DUE_TODAY',
        });
    });

    it('reads "today" and "tomorrow" in the person’s zone', () => {
        // 00:30 on the 16th in Sofia is still the 15th in London.
        const late = time('2026-12-15T22:30:00Z');
        expect(reminderNoticeKind(late, at('2026-12-15T12:00:00Z'), SOFIA)).toBe('TASK_DUE_DAY');
        expect(reminderNoticeKind(late, at('2026-12-15T12:00:00Z'), 'Europe/London')).toBe('TASK_DUE_TODAY');
        expect(reminderNoticeKind(date('2026-12-18'), at('2026-12-15T12:00:00Z'), SOFIA)).toBeNull();
    });
});

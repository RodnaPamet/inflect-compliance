/**
 * A task's deadline (Inflect Business P05.1b): an instant is stored in UTC
 * with the zone it was set in; a date-only deadline stays a calendar day,
 * whose last instant in its zone is what "overdue" compares against. Both
 * Sofia daylight-saving days are crossed here, where a day is 23 or 25 hours
 * long and a fixed offset would be an hour wrong.
 */
import {
    canonicalTimeZone,
    deadlineJson,
    deadlineOf,
    endOfLocalDay,
    isPastDeadline,
    localDateOf,
    parseLocalDate,
    startOfLocalDay,
    storedDeadline,
    zonedTimeToUtc,
} from '@/lib/tasks/deadline';

const SOFIA = 'Europe/Sofia';

describe('calendar days and zones', () => {
    it('reads a real calendar day and nothing else', () => {
        expect(parseLocalDate('2026-12-13')).toEqual({ year: 2026, month: 12, day: 13 });
        expect(parseLocalDate('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
        for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-1-5', '13/12/2026', '', null, 20261213]) {
            expect(parseLocalDate(bad)).toBeNull();
        }
    });

    it('accepts an IANA zone in its canonical spelling and refuses an offset or a typo', () => {
        expect(canonicalTimeZone(SOFIA)).toBe(SOFIA);
        expect(canonicalTimeZone('UTC')).toBe('UTC');
        for (const bad of ['UTC+2', 'Europe/Sofija', '', 'x'.repeat(65), undefined, 2]) {
            expect(canonicalTimeZone(bad)).toBeNull();
        }
    });

    it('reads Etc/UTC as UTC, and refuses the other names Intl folds into UTC or another zone', () => {
        expect(canonicalTimeZone('Etc/UTC')).toBe('UTC');
        // GMT, Zulu and UCT all resolve to UTC but are not names a deadline is stored under.
        expect(canonicalTimeZone('GMT')).toBeNull();
        expect(canonicalTimeZone('Zulu')).toBeNull();
        // US/Eastern resolves to America/New_York; EST has no slash at all.
        expect(canonicalTimeZone('US/Eastern')).toBeNull();
        expect(canonicalTimeZone('EST')).toBeNull();
    });

    it('refuses a real day outside the years a deadline may fall in', () => {
        expect(parseLocalDate('1969-12-31')).toBeNull();
        expect(parseLocalDate('1970-01-01')).toEqual({ year: 1970, month: 1, day: 1 });
        expect(parseLocalDate('0999-06-15')).toBeNull();
    });
});

describe('the two Sofia daylight-saving days', () => {
    it('the spring day is 23 hours long, and its last instant is 20:59:59.999Z', () => {
        expect(startOfLocalDay('2027-03-28', SOFIA).toISOString()).toBe('2027-03-27T22:00:00.000Z');
        expect(endOfLocalDay('2027-03-28', SOFIA).toISOString()).toBe('2027-03-28T20:59:59.999Z');
        expect(endOfLocalDay('2027-03-28', SOFIA).getTime() + 1 - startOfLocalDay('2027-03-28', SOFIA).getTime()).toBe(23 * 3600_000);
    });

    it('the autumn day is 25 hours long, and its last instant is 21:59:59.999Z', () => {
        expect(startOfLocalDay('2026-10-25', SOFIA).toISOString()).toBe('2026-10-24T21:00:00.000Z');
        expect(endOfLocalDay('2026-10-25', SOFIA).toISOString()).toBe('2026-10-25T21:59:59.999Z');
        expect(endOfLocalDay('2026-10-25', SOFIA).getTime() + 1 - startOfLocalDay('2026-10-25', SOFIA).getTime()).toBe(25 * 3600_000);
    });

    it('a wall-clock time on either side of a change maps to its own offset', () => {
        expect(zonedTimeToUtc({ year: 2027, month: 3, day: 28, hour: 2, minute: 30 }, SOFIA).toISOString()).toBe('2027-03-28T00:30:00.000Z');
        expect(zonedTimeToUtc({ year: 2027, month: 3, day: 28, hour: 5 }, SOFIA).toISOString()).toBe('2027-03-28T02:00:00.000Z');
        expect(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 2 }, SOFIA).toISOString()).toBe('2026-10-24T23:00:00.000Z');
        expect(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 5 }, SOFIA).toISOString()).toBe('2026-10-25T03:00:00.000Z');
    });

    it('a time in the spring gap is read as far past the gap, and an autumn repeat as its earlier instant', () => {
        // 03:00 to 04:00 never happens in Sofia on 2027-03-28: 03:30 is 04:30 summer time.
        expect(zonedTimeToUtc({ year: 2027, month: 3, day: 28, hour: 3, minute: 30 }, SOFIA).toISOString()).toBe('2027-03-28T01:30:00.000Z');
        expect(zonedTimeToUtc({ year: 2027, month: 3, day: 28, hour: 3, minute: 30, ms: 250 }, SOFIA).toISOString()).toBe('2027-03-28T01:30:00.250Z');
        // 03:00 to 04:00 happens twice on 2026-10-25: the summer-time one comes first.
        expect(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 3, minute: 30 }, SOFIA).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    });

    it('the local day of an instant follows the zone, not UTC', () => {
        expect(localDateOf(new Date('2026-10-25T21:30:00.000Z'), SOFIA)).toBe('2026-10-25');
        expect(localDateOf(new Date('2026-10-25T22:30:00.000Z'), SOFIA)).toBe('2026-10-26');
        expect(localDateOf(new Date('2027-03-28T21:30:00.000Z'), SOFIA)).toBe('2027-03-29');
    });
});

describe('what is stored, and read back', () => {
    it('a date-only deadline keeps its day and zone, and is due at that day\'s last instant', () => {
        const stored = storedDeadline({ kind: 'DATE', on: '2026-10-25', timeZone: SOFIA });
        expect(stored.dueOn?.toISOString()).toBe('2026-10-25T00:00:00.000Z');
        expect(stored.dueTimeZone).toBe(SOFIA);
        expect(stored.dueAt?.toISOString()).toBe('2026-10-25T21:59:59.999Z');
        expect(deadlineOf(stored)).toEqual({ kind: 'DATE', on: '2026-10-25', timeZone: SOFIA });
    });

    it('a timed deadline is the instant in UTC with no day', () => {
        const at = new Date('2026-12-14T08:30:00.000Z');
        const stored = storedDeadline({ kind: 'TIME', at, timeZone: SOFIA });
        expect(stored).toEqual({ dueAt: at, dueOn: null, dueTimeZone: SOFIA });
        expect(deadlineJson(deadlineOf(stored))).toEqual({ kind: 'TIME', at: '2026-12-14T08:30:00.000Z', timeZone: SOFIA });
    });

    it('no deadline is stored as nothing and is never past', () => {
        const none = storedDeadline(null);
        expect(none).toEqual({ dueAt: null, dueOn: null, dueTimeZone: null });
        expect(deadlineOf(none)).toBeNull();
        expect(isPastDeadline(none, new Date('2100-01-01'))).toBe(false);
    });

    it('a date-only deadline is not overdue during its own day, and is the moment the day ends', () => {
        const stored = storedDeadline({ kind: 'DATE', on: '2027-03-28', timeZone: SOFIA });
        expect(isPastDeadline(stored, new Date('2027-03-28T20:59:59.999Z'))).toBe(false);
        expect(isPastDeadline(stored, new Date('2027-03-28T21:00:00.000Z'))).toBe(true);
    });

    it('a day that is not a calendar day is refused, never stored or bounded', () => {
        expect(() => storedDeadline({ kind: 'DATE', on: '2026-02-30', timeZone: SOFIA })).toThrow('Not a calendar day: 2026-02-30');
        expect(() => startOfLocalDay('2026-13-01', SOFIA)).toThrow(RangeError);
        expect(() => endOfLocalDay('not-a-day', SOFIA)).toThrow('Not a calendar day: not-a-day');
    });

    it('a row stored with no zone reads back in UTC, for a day and for an instant', () => {
        expect(deadlineOf({ dueAt: new Date('2026-10-25T23:59:59.999Z'), dueOn: new Date('2026-10-25T00:00:00.000Z'), dueTimeZone: null }))
            .toEqual({ kind: 'DATE', on: '2026-10-25', timeZone: 'UTC' });
        const at = new Date('2026-12-14T08:30:00.000Z');
        expect(deadlineOf({ dueAt: at, dueOn: null, dueTimeZone: null })).toEqual({ kind: 'TIME', at, timeZone: 'UTC' });
    });

    it('as JSON a day stays a day, and no deadline is null', () => {
        expect(deadlineJson({ kind: 'DATE', on: '2026-10-25', timeZone: SOFIA })).toEqual({ kind: 'DATE', on: '2026-10-25', timeZone: SOFIA });
        expect(deadlineJson(null)).toBeNull();
    });

    it('a wall-clock time with seconds keeps them', () => {
        expect(zonedTimeToUtc({ year: 2026, month: 12, day: 14, hour: 10, minute: 30, second: 45 }, SOFIA).toISOString()).toBe('2026-12-14T08:30:45.000Z');
        expect(zonedTimeToUtc({ year: 2026, month: 12, day: 14 }, SOFIA).toISOString()).toBe('2026-12-13T22:00:00.000Z');
    });
});

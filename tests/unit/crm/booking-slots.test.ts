import {
    bookingRangeOf,
    offeredSlots,
    offeredStart,
    overlapsTaken,
    parseClosedDates,
    parseWeeklyHours,
    startsOnDay,
    wallClockOf,
    type BookingRules,
} from '@/lib/crm/booking-slots';

const SOFIA = 'Europe/Sofia';

function rules(over: Partial<BookingRules> = {}): BookingRules {
    return {
        timeZone: SOFIA,
        durationMinutes: 30,
        slotStepMinutes: 30,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 0,
        minimumNoticeMinutes: 0,
        horizonDays: 90,
        weeklyHours: [{ weekday: 1, startMinute: 9 * 60, endMinute: 12 * 60 }],
        closedDates: [],
        ...over,
    };
}

const iso = (d: Date) => d.toISOString();
const NOW = new Date('2027-02-01T00:00:00Z');

describe('weekly hours and closed days as stored', () => {
    it('accepts windows on the grid and orders them', () => {
        expect(
            parseWeeklyHours([
                { weekday: 2, startMinute: 600, endMinute: 720 },
                { weekday: 1, startMinute: 780, endMinute: 1440 },
                { weekday: 1, startMinute: 540, endMinute: 720 },
            ]),
        ).toEqual([
            { weekday: 1, startMinute: 540, endMinute: 720 },
            { weekday: 1, startMinute: 780, endMinute: 1440 },
            { weekday: 2, startMinute: 600, endMinute: 720 },
        ]);
    });

    it.each([
        ['nothing', []],
        ['not a list', { weekday: 1 }],
        ['weekday 0', [{ weekday: 0, startMinute: 540, endMinute: 600 }]],
        ['weekday 8', [{ weekday: 8, startMinute: 540, endMinute: 600 }]],
        ['off the five-minute grid', [{ weekday: 1, startMinute: 541, endMinute: 600 }]],
        ['ending before it starts', [{ weekday: 1, startMinute: 600, endMinute: 600 }]],
        ['past midnight', [{ weekday: 1, startMinute: 600, endMinute: 1445 }]],
        ['an extra member', [{ weekday: 1, startMinute: 540, endMinute: 600, label: 'x' }]],
        [
            'two windows of one day overlapping',
            [
                { weekday: 3, startMinute: 540, endMinute: 720 },
                { weekday: 3, startMinute: 700, endMinute: 800 },
            ],
        ],
    ])('refuses %s', (_name, value) => {
        expect(parseWeeklyHours(value)).toBeNull();
    });

    it('refuses more than 21 windows', () => {
        const many = Array.from({ length: 22 }, (_, i) => ({ weekday: (i % 7) + 1, startMinute: Math.floor(i / 7) * 120, endMinute: Math.floor(i / 7) * 120 + 60 }));
        expect(parseWeeklyHours(many)).toBeNull();
    });

    it('checks closed days', () => {
        expect(parseClosedDates(['2027-12-25', '2027-01-01'])).toEqual(['2027-01-01', '2027-12-25']);
        expect(parseClosedDates([])).toEqual([]);
        expect(parseClosedDates(['2027-02-30'])).toBeNull();
        expect(parseClosedDates(['2027-01-01', '2027-01-01'])).toBeNull();
        expect(parseClosedDates('2027-01-01')).toBeNull();
    });
});

describe('the slots of one ordinary day in Sofia', () => {
    // 2027-03-01 is a Monday; Sofia is UTC+2 in winter.
    it('starts on the grid from each window and ends inside it', () => {
        const slots = startsOnDay(rules({ durationMinutes: 45, slotStepMinutes: 30 }), '2027-03-01');
        expect(slots.map((s) => s.localTime)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00']);
        expect(iso(slots[0].startsAt)).toBe('2027-03-01T07:00:00.000Z');
        expect(iso(slots[4].endsAt)).toBe('2027-03-01T09:45:00.000Z');
    });

    it('offers nothing on another weekday or a closed day', () => {
        expect(startsOnDay(rules(), '2027-03-02')).toEqual([]);
        expect(startsOnDay(rules({ closedDates: ['2027-03-01'] }), '2027-03-01')).toEqual([]);
    });

    it('reads a window ending at midnight', () => {
        const slots = startsOnDay(rules({ durationMinutes: 60, weeklyHours: [{ weekday: 1, startMinute: 22 * 60, endMinute: 1440 }] }), '2027-03-01');
        expect(slots.map((s) => s.localTime)).toEqual(['22:00', '22:30', '23:00']);
        expect(iso(slots[2].endsAt)).toBe('2027-03-01T22:00:00.000Z');
    });

    it('hides every start whose buffered range overlaps a busy interval', () => {
        const r = rules({ slotStepMinutes: 15, bufferBeforeMinutes: 15, bufferAfterMinutes: 15 });
        const busy = [{ from: new Date('2027-03-01T08:00:00Z'), to: new Date('2027-03-01T08:30:00Z') }]; // 10:00 to 10:30 local
        const slots = offeredSlots(r, { fromDate: '2027-03-01', days: 1 }, NOW, busy);
        const times = slots.map((s) => s.localTime);
        expect(times).toContain('09:15'); // blocked 09:00 to 10:00 touches the busy start, half-open
        expect(times).toContain('10:45');
        for (const hidden of ['09:30', '09:45', '10:00', '10:15', '10:30']) expect(times).not.toContain(hidden);
    });

    it('applies notice and horizon in real time', () => {
        const now = new Date('2027-03-01T07:40:00Z'); // 09:40 local
        const withNotice = offeredSlots(rules({ minimumNoticeMinutes: 60 }), { fromDate: '2027-03-01', days: 1 }, now, []);
        expect(withNotice.map((s) => s.localTime)).toEqual(['11:00', '11:30']);
        const horizon = offeredSlots(rules({ horizonDays: 7 }), { fromDate: '2027-03-01', days: 14 }, now, []);
        expect(new Set(horizon.map((s) => s.localDate))).toEqual(new Set(['2027-03-01', '2027-03-08']));
    });

    it('lists at most fourteen days', () => {
        expect(() => offeredSlots(rules(), { fromDate: '2027-03-01', days: 15 }, NOW, [])).toThrow(RangeError);
        expect(() => offeredSlots(rules(), { fromDate: '2027-03-01', days: 0 }, NOW, [])).toThrow(RangeError);
    });

    it('names a start only when the hours give it', () => {
        const r = rules();
        expect(offeredStart(r, new Date('2027-03-01T07:30:00Z'), NOW)?.localTime).toBe('09:30');
        expect(offeredStart(r, new Date('2027-03-01T07:15:00Z'), NOW)).toBeNull(); // off the grid
        expect(offeredStart(r, new Date('2027-03-01T10:00:00Z'), NOW)).toBeNull(); // 12:00, the window's end
        expect(offeredStart(r, new Date('2027-03-02T07:00:00Z'), NOW)).toBeNull(); // a Tuesday
        expect(offeredStart(r, new Date('2027-03-01T07:00:00Z'), new Date('2027-03-01T07:00:01Z'))).toBeNull(); // past
    });

    it('computes the blocked range with the buffers', () => {
        const range = bookingRangeOf({ durationMinutes: 30, bufferBeforeMinutes: 10, bufferAfterMinutes: 5 }, new Date('2027-03-01T07:00:00Z'));
        expect(iso(range.blockedFrom)).toBe('2027-03-01T06:50:00.000Z');
        expect(iso(range.blockedUntil)).toBe('2027-03-01T07:35:00.000Z');
        expect(overlapsTaken([{ from: new Date('2027-03-01T07:35:00Z'), to: new Date('2027-03-01T08:00:00Z') }], range)).toBe(false);
        expect(overlapsTaken([{ from: new Date('2027-03-01T07:34:00Z'), to: new Date('2027-03-01T08:00:00Z') }], range)).toBe(true);
    });
});

describe('the Sofia clock changes', () => {
    const night = (weekday: number, startMinute: number, endMinute: number) => [{ weekday, startMinute, endMinute }];

    it('never offers a start in the spring gap', () => {
        // 2027-03-28, a Sunday: at 03:00 local (01:00 UTC) the clock jumps to 04:00.
        const slots = startsOnDay(rules({ weeklyHours: night(7, 120, 360) }), '2027-03-28');
        expect(slots.map((s) => s.localTime)).toEqual(['02:00', '02:30', '04:00', '04:30', '05:00', '05:30']);
        expect(slots.map((s) => iso(s.startsAt))).toEqual([
            '2027-03-28T00:00:00.000Z',
            '2027-03-28T00:30:00.000Z',
            '2027-03-28T01:00:00.000Z',
            '2027-03-28T01:30:00.000Z',
            '2027-03-28T02:00:00.000Z',
            '2027-03-28T02:30:00.000Z',
        ]);
    });

    it('keeps a meeting crossing the spring change inside the window on the wall clock', () => {
        // A window ending at 04:30 local: a 60-minute meeting at 02:30 ends at 04:30 (01:30 UTC) and fits;
        // at 03:00 none starts, and an hour from 04:00 would end at 05:00, past the window.
        const slots = startsOnDay(rules({ durationMinutes: 60, weeklyHours: night(7, 120, 270) }), '2027-03-28');
        expect(slots.map((s) => s.localTime)).toEqual(['02:00', '02:30']);
        expect(iso(slots[1].endsAt)).toBe('2027-03-28T01:30:00.000Z');
    });

    it('offers a repeated autumn wall time once, at the earlier instant', () => {
        // 2027-10-31, a Sunday: at 04:00 local (01:00 UTC) the clock goes back to 03:00.
        const slots = startsOnDay(rules({ weeklyHours: night(7, 120, 360) }), '2027-10-31');
        expect(slots.map((s) => s.localTime)).toEqual(['02:00', '02:30', '03:00', '03:30', '04:00', '04:30', '05:00', '05:30']);
        const instants = slots.map((s) => iso(s.startsAt));
        expect(instants).toEqual([
            '2027-10-30T23:00:00.000Z',
            '2027-10-30T23:30:00.000Z',
            '2027-10-31T00:00:00.000Z',
            '2027-10-31T00:30:00.000Z',
            '2027-10-31T02:00:00.000Z',
            '2027-10-31T02:30:00.000Z',
            '2027-10-31T03:00:00.000Z',
            '2027-10-31T03:30:00.000Z',
        ]);
        expect(new Set(instants).size).toBe(instants.length);
    });

    it('ends an autumn window at the earlier of its two instants', () => {
        // The window ends at 03:30 local; an hour from 03:00 (00:00 UTC) ends at the second 03:00
        // (01:00 UTC), past the first 03:30 (00:30 UTC), so it is not offered.
        const slots = startsOnDay(rules({ durationMinutes: 60, weeklyHours: night(7, 120, 210) }), '2027-10-31');
        expect(slots.map((s) => s.localTime)).toEqual(['02:00', '02:30']);
    });

    it('names the earlier instant of a repeated wall time, never the later', () => {
        const r = rules({ weeklyHours: night(7, 120, 360) });
        const october = new Date('2027-10-01T00:00:00Z');
        expect(offeredStart(r, new Date('2027-10-31T00:30:00Z'), october)?.localTime).toBe('03:30');
        expect(offeredStart(r, new Date('2027-10-31T01:30:00Z'), october)).toBeNull();
    });
});

describe('the wall clock a booking is shown in', () => {
    it('reads the host zone, not UTC, on either side of a clock change', () => {
        expect(wallClockOf(new Date('2027-02-01T07:00:00Z'), SOFIA)).toEqual({ localDate: '2027-02-01', localTime: '09:00' });
        expect(wallClockOf(new Date('2027-07-01T06:00:00Z'), SOFIA)).toEqual({ localDate: '2027-07-01', localTime: '09:00' });
        expect(wallClockOf(new Date('2027-01-31T22:30:00Z'), SOFIA)).toEqual({ localDate: '2027-02-01', localTime: '00:30' });
    });

    it('names both instants of the repeated autumn hour by the same wall time', () => {
        expect(wallClockOf(new Date('2027-10-31T00:30:00Z'), SOFIA).localTime).toBe('03:30');
        expect(wallClockOf(new Date('2027-10-31T01:30:00Z'), SOFIA).localTime).toBe('03:30');
    });
});

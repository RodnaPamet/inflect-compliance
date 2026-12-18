/**
 * CRM's booking screens (Inflect Business P08.3c): the pure helpers the
 * schedules settings page, the bookings list, the book-a-time dialog and the
 * booking sheet decide with. The schedule form checks a schedule as the
 * server does, so the page never sends rules the routes refuse; the bookings
 * list reads the same API path on the server and in the browser.
 */
import {
    SCHEDULES_LIST_PATH,
    clockToMinutes,
    createScheduleBody,
    isKnownZone,
    minutesToClock,
    newScheduleForm,
    scheduleChangeBody,
    scheduleFormOf,
    schedulePath,
    scheduleRulesOf,
    scheduleStatusBody,
    weekSummary,
    zoneOptions,
    type ScheduleForm,
    type ScheduleWire,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/booking-schedule-ui';
import {
    bookingListPath,
    bookingPath,
    bookingRecordIdOf,
    bookingSlotsPath,
    bookingStatusOf,
    bookingViewOf,
    bookingWhen,
    customerLinkUrl,
    newBookingCommandId,
    shiftLocalDate,
    slotsByDay,
} from '@/app/t/[tenantSlug]/(app)/crm/bookings/bookings-ui';
import { CRM_BOOKING_COMMAND_ID } from '@/app-layer/usecases/crm/bookings';
import { parseWeeklyHours } from '@/lib/crm/booking-slots';

function schedule(over: Partial<ScheduleWire> = {}): ScheduleWire {
    return {
        id: 'sch1',
        scheduleLabel: 'Intro call',
        hostUserId: 'u-host',
        connectionId: 'conn1',
        timeZone: 'Europe/Sofia',
        durationMinutes: 30,
        slotStepMinutes: 30,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 10,
        minimumNoticeMinutes: 240,
        horizonDays: 30,
        holdMinutes: 1440,
        weeklyHours: [
            { weekday: 3, startMinute: 780, endMinute: 1020 },
            { weekday: 1, startMinute: 540, endMinute: 720 },
            { weekday: 1, startMinute: 780, endMinute: 1020 },
        ],
        closedDates: ['2026-12-31', '2026-12-25'],
        status: 'ACTIVE',
        version: 4,
        createdByUserId: 'u-admin',
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-02T10:00:00.000Z',
        can: { manage: true },
        ...over,
    };
}

function withNewForm(edit: (form: ScheduleForm) => void): ScheduleForm {
    const form = newScheduleForm();
    form.scheduleLabel = 'Intro call';
    form.connectionId = 'conn1';
    form.hostUserId = 'u-host';
    edit(form);
    return form;
}

describe('the schedule form', () => {
    it('reads clock times as minutes, 24:00 only as a window end', () => {
        expect(clockToMinutes('09:30')).toBe(570);
        expect(clockToMinutes(' 9:05 ')).toBe(545);
        expect(clockToMinutes('24:00')).toBeNull();
        expect(clockToMinutes('24:00', true)).toBe(1440);
        expect(clockToMinutes('24:05', true)).toBeNull();
        expect(clockToMinutes('12:60')).toBeNull();
        expect(clockToMinutes('noon')).toBeNull();
        expect(minutesToClock(0)).toBe('00:00');
        expect(minutesToClock(545)).toBe('09:05');
        expect(minutesToClock(1440)).toBe('24:00');
    });

    it('a new schedule is weekdays 09:00 to 17:00 in Sofia, and its rules pass the server’s own parser', () => {
        const form = withNewForm(() => undefined);
        expect(form.timeZone).toBe('Europe/Sofia');
        expect(form.hours[6]).toEqual([]);
        expect(form.hours[7]).toEqual([]);
        const checked = createScheduleBody(form);
        expect(checked.ok).toBe(true);
        if (!checked.ok) return;
        expect(checked.body).toMatchObject({
            connectionId: 'conn1',
            hostUserId: 'u-host',
            scheduleLabel: 'Intro call',
            timeZone: 'Europe/Sofia',
            durationMinutes: 30,
            holdMinutes: 1440,
            closedDates: [],
        });
        expect(parseWeeklyHours(checked.body.weeklyHours)).toHaveLength(5);
    });

    it('names the first thing wrong, as the server would refuse it', () => {
        expect(scheduleRulesOf(withNewForm((f) => (f.scheduleLabel = '   ')))).toEqual({ ok: false, problem: { field: 'scheduleLabel' } });
        expect(scheduleRulesOf(withNewForm((f) => (f.timeZone = 'Mars/Olympus')))).toEqual({ ok: false, problem: { field: 'timeZone' } });
        expect(scheduleRulesOf(withNewForm((f) => (f.numbers.durationMinutes = '7')))).toEqual({
            ok: false,
            problem: { field: 'number', number: 'durationMinutes', min: 5, max: 480, step: 5 },
        });
        expect(scheduleRulesOf(withNewForm((f) => (f.numbers.horizonDays = '91')))).toMatchObject({
            ok: false,
            problem: { field: 'number', number: 'horizonDays' },
        });
        expect(scheduleRulesOf(withNewForm((f) => (f.numbers.holdMinutes = '1.5')))).toMatchObject({
            ok: false,
            problem: { field: 'number', number: 'holdMinutes' },
        });
        expect(scheduleRulesOf(withNewForm((f) => (f.hours[2] = [{ start: '09:03', end: '12:00' }])))).toEqual({
            ok: false,
            problem: { field: 'window', weekday: 2, problem: 'TIME' },
        });
        expect(scheduleRulesOf(withNewForm((f) => (f.hours[2] = [{ start: '12:00', end: '09:00' }])))).toEqual({
            ok: false,
            problem: { field: 'window', weekday: 2, problem: 'ORDER' },
        });
        expect(
            scheduleRulesOf(
                withNewForm(
                    (f) =>
                        (f.hours[2] = [
                            { start: '13:00', end: '17:00' },
                            { start: '09:00', end: '13:30' },
                        ]),
                ),
            ),
        ).toEqual({ ok: false, problem: { field: 'window', weekday: 2, problem: 'OVERLAP' } });
        const noHours = withNewForm((f) => {
            for (const d of [1, 2, 3, 4, 5] as const) f.hours[d] = [];
        });
        expect(scheduleRulesOf(noHours)).toEqual({ ok: false, problem: { field: 'hours', problem: 'NONE' } });
        expect(scheduleRulesOf(withNewForm((f) => (f.closedDates = ['31.12.2026'])))).toEqual({ ok: false, problem: { field: 'closedDates' } });
    });

    it('takes a window to the day’s end, and sorts and de-duplicates closed dates', () => {
        const form = withNewForm((f) => {
            f.hours[6] = [{ start: '20:00', end: '24:00' }];
            f.closedDates = ['2026-12-31', '2026-12-24', '2026-12-31'];
        });
        const checked = scheduleRulesOf(form);
        expect(checked.ok).toBe(true);
        if (!checked.ok) return;
        expect(checked.rules.weeklyHours).toContainEqual({ weekday: 6, startMinute: 1200, endMinute: 1440 });
        expect(checked.rules.closedDates).toEqual(['2026-12-24', '2026-12-31']);
    });

    it('adding needs a calendar and a host', () => {
        expect(createScheduleBody(withNewForm((f) => (f.connectionId = null)))).toEqual({ ok: false, problem: { field: 'connectionId' } });
        expect(createScheduleBody(withNewForm((f) => (f.hostUserId = null)))).toEqual({ ok: false, problem: { field: 'hostUserId' } });
    });

    it('an unchanged form changes nothing; a change sends only what differs, with the version read', () => {
        const s = schedule();
        const form = scheduleFormOf(s);
        expect(form.hours[1]).toEqual([
            { start: '09:00', end: '12:00' },
            { start: '13:00', end: '17:00' },
        ]);
        expect(form.closedDates).toEqual(['2026-12-25', '2026-12-31']);
        expect(scheduleChangeBody(s, form)).toEqual({ ok: true, body: null });

        form.numbers.bufferAfterMinutes = '15';
        form.hours[3] = [{ start: '13:00', end: '18:00' }];
        expect(scheduleChangeBody(s, form)).toEqual({
            ok: true,
            body: {
                expectedVersion: 4,
                bufferAfterMinutes: 15,
                weeklyHours: [
                    { weekday: 1, startMinute: 540, endMinute: 720 },
                    { weekday: 1, startMinute: 780, endMinute: 1020 },
                    { weekday: 3, startMinute: 780, endMinute: 1080 },
                ],
            },
        });
        expect(scheduleStatusBody(s, 'PAUSED')).toEqual({ expectedVersion: 4, status: 'PAUSED' });
    });

    it('summarises a week by weekday, leaving out days without hours', () => {
        expect(weekSummary(schedule())).toEqual([
            { weekday: 1, ranges: '09:00–12:00, 13:00–17:00' },
            { weekday: 3, ranges: '13:00–17:00' },
        ]);
    });

    it('lists the schedule’s zone first when the browser does not know it', () => {
        expect(isKnownZone('Europe/Sofia')).toBe(true);
        expect(isKnownZone('')).toBe(false);
        expect(zoneOptions('Europe/Sofia')).toContain('Europe/Sofia');
        expect(zoneOptions('Legacy/Zone')[0]).toBe('Legacy/Zone');
    });

    it('reads every schedule, paused and retired too, from the admin section', () => {
        expect(SCHEDULES_LIST_PATH).toBe('/admin/crm/booking-schedules?includeInactive=true');
        expect(schedulePath('sch/1')).toBe('/admin/crm/booking-schedules/sch%2F1');
    });
});

describe('the bookings list', () => {
    const now = new Date('2026-12-18T15:30:00.000Z');

    it('reads its view, record and status from the address, and nothing else', () => {
        expect(bookingViewOf('past')).toBe('past');
        expect(bookingViewOf('everything')).toBe('upcoming');
        expect(bookingViewOf(null)).toBe('upcoming');
        expect(bookingRecordIdOf('bk_1-A')).toBe('bk_1-A');
        expect(bookingRecordIdOf('../x')).toBeNull();
        expect(bookingStatusOf('CONFIRMED')).toBe('CONFIRMED');
        expect(bookingStatusOf('confirmed')).toBeNull();
    });

    it('names one API path per view and filters, the same on the server and in the browser', () => {
        expect(bookingListPath({ view: 'upcoming', scheduleId: null, status: null }, now)).toBe('/crm/bookings');
        expect(bookingListPath({ view: 'conflicts', scheduleId: 'sch1', status: null }, now)).toBe('/crm/bookings?conflictsOnly=true&scheduleId=sch1');
        expect(bookingListPath({ view: 'past', scheduleId: null, status: 'NO_SHOW' }, now)).toBe(
            '/crm/bookings?from=2026-11-18T00%3A00%3A00.000Z&to=2026-12-18T00%3A00%3A00.000Z&status=NO_SHOW',
        );
        // Any instant of the same UTC day names the same past range.
        expect(bookingListPath({ view: 'past', scheduleId: null, status: null }, new Date('2026-12-18T00:00:01.000Z'))).toBe(
            bookingListPath({ view: 'past', scheduleId: null, status: null }, new Date('2026-12-18T23:59:59.000Z')),
        );
    });

    it('builds the booking, command and slot paths', () => {
        expect(bookingPath('b1')).toBe('/crm/bookings/b1');
        expect(bookingPath('b1', 'links')).toBe('/crm/bookings/b1/links');
        expect(bookingSlotsPath('sch1', '2026-12-21', 7)).toBe('/crm/booking-schedules/sch1/slots?fromDate=2026-12-21&days=7');
    });

    it('shows a booking on its host’s wall clock, across the Sofia clock change', () => {
        expect(bookingWhen({ startsAt: '2026-12-21T08:00:00.000Z', endsAt: '2026-12-21T08:30:00.000Z', timeZone: 'Europe/Sofia' })).toEqual({
            localDate: '2026-12-21',
            times: '10:00–10:30',
        });
        expect(bookingWhen({ startsAt: '2026-07-01T07:00:00.000Z', endsAt: '2026-07-01T07:30:00.000Z', timeZone: 'Europe/Sofia' })).toEqual({
            localDate: '2026-07-01',
            times: '10:00–10:30',
        });
    });

    it('groups a listing’s slots by local day, in order', () => {
        const slot = (localDate: string, localTime: string) => ({ startsAt: `${localDate}T00:00:00.000Z`, endsAt: `${localDate}T00:30:00.000Z`, localDate, localTime });
        const days = slotsByDay([slot('2026-12-21', '09:00'), slot('2026-12-21', '09:30'), slot('2026-12-22', '09:00')]);
        expect(days.map((d) => [d.localDate, d.slots.map((s) => s.localTime)])).toEqual([
            ['2026-12-21', ['09:00', '09:30']],
            ['2026-12-22', ['09:00']],
        ]);
        expect(slotsByDay([])).toEqual([]);
    });

    it('moves a local day by whole days across months and years', () => {
        expect(shiftLocalDate('2026-12-28', 7)).toBe('2027-01-04');
        expect(shiftLocalDate('2026-03-30', -7)).toBe('2026-03-23');
    });

    it('mints a command id the booking routes accept, a new one each time', () => {
        const a = newBookingCommandId();
        const b = newBookingCommandId();
        expect(CRM_BOOKING_COMMAND_ID.test(a)).toBe(true);
        expect(a).not.toBe(b);
    });

    it('a customer link opens at the public booking address', () => {
        expect(customerLinkUrl('https://app.example', 'cbk_abc')).toBe('https://app.example/crm-booking/cbk_abc');
    });
});

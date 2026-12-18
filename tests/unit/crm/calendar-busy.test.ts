/**
 * A calendar's busy times (Inflect Business P08.3a), pure parts: how events
 * expand into the intervals that take time (a series keeps its wall time in
 * Europe/Sofia across both daylight-saving changes, cancelling one occurrence
 * keeps the series, a moved occurrence takes its new time only), and how the
 * synthetic calendar pages, expires a cursor and refuses a grant without
 * free and busy access.
 */
import { busyIntervals, type CrmCalendarEventTimes } from '@/lib/crm/calendar-busy';
import {
    readSyntheticCalendar,
    readSyntheticCalendarCursor,
    syntheticCalendarCursor,
    syntheticChannelAdapter,
    type SyntheticCalendar,
    type SyntheticCalendarEvent,
} from '@/lib/crm/channels/synthetic';
import type { CrmChannelScope } from '@/lib/crm/channels/contract';

const HOUR = 3_600_000;
const SOFIA = 'Europe/Sofia';

function single(id: string, startsAt: string, endsAt: string, status: CrmCalendarEventTimes['status'] = 'BUSY'): CrmCalendarEventTimes {
    return {
        providerEventId: id,
        status,
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
        timeZone: null,
        recurrence: null,
        seriesEventId: null,
        originalStartsAt: null,
    };
}

function series(
    id: string,
    startsAt: string,
    hours: number,
    recurrence: Partial<NonNullable<CrmCalendarEventTimes['recurrence']>> = {},
    status: CrmCalendarEventTimes['status'] = 'BUSY',
): CrmCalendarEventTimes {
    const start = new Date(startsAt);
    return {
        providerEventId: id,
        status,
        startsAt: start,
        endsAt: new Date(start.getTime() + hours * HOUR),
        timeZone: SOFIA,
        recurrence: { frequency: 'DAILY', interval: 1, count: null, until: null, ...recurrence },
        seriesEventId: null,
        originalStartsAt: null,
    };
}

function exception(
    id: string,
    seriesId: string,
    originalStartsAt: string,
    startsAt: string,
    endsAt: string,
    status: CrmCalendarEventTimes['status'] = 'BUSY',
): CrmCalendarEventTimes {
    return { ...single(id, startsAt, endsAt, status), seriesEventId: seriesId, originalStartsAt: new Date(originalStartsAt) };
}

const range = (from: string, to: string) => ({ from: new Date(from), to: new Date(to) });
const starts = (events: CrmCalendarEventTimes[], r: { from: Date; to: Date }) =>
    busyIntervals(events, r).map((i) => i.startsAt.toISOString());

describe('busyIntervals', () => {
    it('keeps a single event whole when it overlaps, and drops free and cancelled ones', () => {
        const events = [
            single('a', '2027-02-01T08:00:00Z', '2027-02-01T10:00:00Z'),
            single('free', '2027-02-01T11:00:00Z', '2027-02-01T12:00:00Z', 'FREE'),
            single('gone', '2027-02-01T13:00:00Z', '2027-02-01T14:00:00Z', 'CANCELLED'),
            single('later', '2027-02-02T08:00:00Z', '2027-02-02T09:00:00Z'),
        ];
        const out = busyIntervals(events, range('2027-02-01T09:00:00Z', '2027-02-02T00:00:00Z'));
        expect(out).toEqual([
            {
                startsAt: new Date('2027-02-01T08:00:00Z'),
                endsAt: new Date('2027-02-01T10:00:00Z'),
                providerEventId: 'a',
                occurrenceStartsAt: null,
            },
        ]);
    });

    it('keeps a 09:00 Sofia meeting at 09:00 across the spring change', () => {
        // 28 March 2027: 03:00 EET becomes 04:00 EEST.
        const daily = series('s', '2027-03-26T07:00:00Z', 1);
        expect(starts([daily], range('2027-03-26T00:00:00Z', '2027-03-31T00:00:00Z'))).toEqual([
            '2027-03-26T07:00:00.000Z',
            '2027-03-27T07:00:00.000Z',
            '2027-03-28T06:00:00.000Z',
            '2027-03-29T06:00:00.000Z',
            '2027-03-30T06:00:00.000Z',
        ]);
    });

    it('moves an occurrence the spring change skips an hour later, and takes the first of an autumn repeat', () => {
        // 03:30 does not exist on 28 March 2027 in Sofia: it starts at 04:30 EEST.
        const spring = series('spring', '2027-03-27T01:30:00Z', 0.5);
        expect(starts([spring], range('2027-03-27T00:00:00Z', '2027-03-30T00:00:00Z'))).toEqual([
            '2027-03-27T01:30:00.000Z',
            '2027-03-28T01:30:00.000Z',
            '2027-03-29T00:30:00.000Z',
        ]);
        // 03:30 happens twice on 31 October 2027 in Sofia: the first, in EEST.
        const autumn = series('autumn', '2027-10-30T00:30:00Z', 0.5);
        expect(starts([autumn], range('2027-10-30T00:00:00Z', '2027-11-02T00:00:00Z'))).toEqual([
            '2027-10-30T00:30:00.000Z',
            '2027-10-31T00:30:00.000Z',
            '2027-11-01T01:30:00.000Z',
        ]);
    });

    it('cancels one occurrence and keeps the rest of the series', () => {
        const weekly = series('w', '2027-02-01T08:00:00Z', 1, { frequency: 'WEEKLY', count: 4 });
        const cancelled = exception('w-2', 'w', '2027-02-08T08:00:00Z', '2027-02-08T08:00:00Z', '2027-02-08T09:00:00Z', 'CANCELLED');
        expect(starts([weekly, cancelled], range('2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z'))).toEqual([
            '2027-02-01T08:00:00.000Z',
            '2027-02-15T08:00:00.000Z',
            '2027-02-22T08:00:00.000Z',
        ]);
    });

    it('takes a moved occurrence at its new time only', () => {
        const weekly = series('w', '2027-02-01T08:00:00Z', 1, { frequency: 'WEEKLY', count: 3 });
        const moved = exception('w-3', 'w', '2027-02-15T08:00:00Z', '2027-02-16T12:00:00Z', '2027-02-16T13:00:00Z');
        const out = busyIntervals([weekly, moved], range('2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z'));
        expect(out.map((i) => [i.startsAt.toISOString(), i.providerEventId, i.occurrenceStartsAt?.toISOString() ?? null])).toEqual([
            ['2027-02-01T08:00:00.000Z', 'w', '2027-02-01T08:00:00.000Z'],
            ['2027-02-08T08:00:00.000Z', 'w', '2027-02-08T08:00:00.000Z'],
            ['2027-02-16T12:00:00.000Z', 'w-3', null],
        ]);
    });

    it('takes nothing for a cancelled series, its exceptions included, and keeps an exception whose series it does not know', () => {
        const gone = series('g', '2027-02-01T08:00:00Z', 1, { count: 5 }, 'CANCELLED');
        const goneMoved = exception('g-2', 'g', '2027-02-02T08:00:00Z', '2027-02-02T10:00:00Z', '2027-02-02T11:00:00Z');
        const orphan = exception('o-1', 'unknown', '2027-02-03T08:00:00Z', '2027-02-03T15:00:00Z', '2027-02-03T16:00:00Z');
        expect(starts([gone, goneMoved, orphan], range('2027-02-01T00:00:00Z', '2027-02-10T00:00:00Z'))).toEqual([
            '2027-02-03T15:00:00.000Z',
        ]);
    });

    it('stops a series at its count and its end, counting from its first occurrence however late the range starts', () => {
        const counted = series('c', '2027-01-01T08:00:00Z', 1, { count: 10 });
        expect(starts([counted], range('2027-01-08T00:00:00Z', '2027-01-20T00:00:00Z'))).toEqual([
            '2027-01-08T08:00:00.000Z',
            '2027-01-09T08:00:00.000Z',
            '2027-01-10T08:00:00.000Z',
        ]);
        const ended = series('e', '2027-01-01T08:00:00Z', 1, { interval: 2, until: new Date('2027-01-07T08:00:00Z') });
        expect(starts([ended], range('2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z'))).toEqual([
            '2027-01-01T08:00:00.000Z',
            '2027-01-03T08:00:00.000Z',
            '2027-01-05T08:00:00.000Z',
            '2027-01-07T08:00:00.000Z',
        ]);
    });

    it('reports an occurrence that began before the range and runs into it', () => {
        const long = series('l', '2027-03-01T20:00:00Z', 6, { count: 3 });
        expect(starts([long], range('2027-03-03T00:00:00Z', '2027-03-04T00:00:00Z'))).toEqual([
            '2027-03-02T20:00:00.000Z',
            '2027-03-03T20:00:00.000Z',
        ]);
    });
});

function calendar(events: SyntheticCalendarEvent[], keptFrom = 1): SyntheticCalendar {
    return {
        async read(afterSeq, take) {
            const kept = events.filter((e) => e.seq >= keptFrom).sort((a, b) => a.seq - b.seq);
            return { events: kept.filter((e) => e.seq > afterSeq).slice(0, take), firstSeq: kept[0]?.seq ?? null };
        },
    };
}

function change(seq: number, id: string, version: number): SyntheticCalendarEvent {
    return {
        seq,
        providerEventId: id,
        providerVersion: version,
        status: 'BUSY',
        startsAt: new Date('2027-02-01T08:00:00Z'),
        endsAt: new Date('2027-02-01T09:00:00Z'),
        recurrence: null,
        timeZone: null,
        seriesEventId: null,
        originalStartsAt: null,
    };
}

async function tokenFor(scopes: CrmChannelScope[], address = 'team@example.test'): Promise<string> {
    const grant = await syntheticChannelAdapter.authorize({ kind: 'CALENDAR', address, scopes });
    if (!grant.ok) throw new Error('no grant');
    return grant.value.token;
}

describe('the synthetic calendar', () => {
    it('pages its changes from a cursor, and gives no place in the list away', async () => {
        const token = await tokenFor(['CALENDAR_FREEBUSY']);
        const cal = calendar([change(1, 'a', 1), change(2, 'b', 1), change(3, 'a', 2)]);
        const first = await readSyntheticCalendar(token, { cursor: null, limit: 2 }, cal);
        expect(first).toMatchObject({ ok: true, value: { nextCursor: 'syn-cal.2', more: true } });
        if (!first.ok) throw new Error('unreachable');
        expect(first.value.events.map((e) => [e.providerEventId, e.providerVersion])).toEqual([['a', 1], ['b', 1]]);
        expect(first.value.events[0]).not.toHaveProperty('seq');
        const second = await readSyntheticCalendar(token, { cursor: first.value.nextCursor, limit: 2 }, cal);
        expect(second).toMatchObject({ ok: true, value: { nextCursor: 'syn-cal.3', more: false } });
        const empty = await readSyntheticCalendar(token, { cursor: 'syn-cal.3', limit: 2 }, cal);
        expect(empty).toEqual({ ok: true, value: { events: [], nextCursor: 'syn-cal.3', more: false } });
        expect(readSyntheticCalendarCursor(syntheticCalendarCursor(42))).toBe(42);
        expect(readSyntheticCalendarCursor('syn-mail.4')).toBeNull();
    });

    it('expires a cursor that points before the changes it still keeps, and reads everything from no cursor', async () => {
        const token = await tokenFor(['CALENDAR_FREEBUSY']);
        const cal = calendar([change(1, 'a', 1), change(2, 'b', 1), change(3, 'c', 1)], 3);
        expect(await readSyntheticCalendar(token, { cursor: 'syn-cal.1', limit: 10 }, cal)).toEqual({ ok: false, failure: 'CURSOR_EXPIRED' });
        expect(await readSyntheticCalendar(token, { cursor: 'not-a-cursor', limit: 10 }, cal)).toEqual({ ok: false, failure: 'CURSOR_EXPIRED' });
        const all = await readSyntheticCalendar(token, { cursor: null, limit: 10 }, cal);
        expect(all.ok && all.value.events.map((e) => e.providerEventId)).toEqual(['c']);
    });

    it('refuses a grant without free and busy access, and answers its fixtures with a failure code', async () => {
        const cal = calendar([change(1, 'a', 1)]);
        const mailOnly = await syntheticChannelAdapter.authorize({ kind: 'MAILBOX', address: 'desk@example.test', scopes: ['MAIL_METADATA'] });
        if (!mailOnly.ok) throw new Error('no grant');
        expect(await readSyntheticCalendar(mailOnly.value.token, { cursor: null, limit: 10 }, cal)).toEqual({ ok: false, failure: 'REFUSED' });
        // A grant whose provider has since become unreachable.
        const unreachable = `syn1.${Buffer.from(JSON.stringify({ s: ['CALENDAR_FREEBUSY'], t: 'unavailable' })).toString('base64url')}.${'x'.repeat(24)}`;
        expect(await readSyntheticCalendar(unreachable, { cursor: null, limit: 10 }, cal)).toEqual({ ok: false, failure: 'UNAVAILABLE' });
        expect(await readSyntheticCalendar(await tokenFor(['CALENDAR_FREEBUSY'], 'team+revoked@example.test'), { cursor: null, limit: 10 }, cal))
            .toEqual({ ok: false, failure: 'GRANT_REVOKED' });
        expect(await readSyntheticCalendar('not-a-token', { cursor: null, limit: 10 }, cal)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
        // Without a calendar it reads as empty.
        expect(await syntheticChannelAdapter.listEvents(await tokenFor(['CALENDAR_FREEBUSY']), { cursor: null, limit: 10 })).toEqual({
            ok: true,
            value: { events: [], nextCursor: 'syn-cal.0', more: false },
        });
    });
});

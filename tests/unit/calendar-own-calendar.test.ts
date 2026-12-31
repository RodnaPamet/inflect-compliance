/**
 * The calendar Inflect makes for itself (`own-calendar.ts`, owner decision 856),
 * against a scripted transport through the real resilient layer: made once,
 * found by its id, under a name of its own where the provider keeps names
 * apart, and deleted only when nothing is left in it, on any page.
 */
import { createOwnCalendar, MAX_CALENDAR_NAMES } from '@/app-layer/integrations/providers/calendar/own-calendar';
import { CalendarWriteError, UnansweredCreateError } from '@/app-layer/integrations/providers/calendar/calendar-http';
import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import type { CalendarProvider } from '@/app-layer/integrations/providers/calendar/token';

const ID = 'inflect-cal@group.calendar.google.com';
const LISTING = 'calendar#events';
const IN_PATH = 'inflect-cal%40group.calendar.google.com';

interface Call {
    method: string;
    url: string;
    body: unknown;
    prefer: string | null;
}

function scripted(answers: Array<Response | Error>) {
    const calls: Call[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
            method: String(init?.method),
            url: String(input),
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            prefer: new Headers(init?.headers).get('prefer'),
        });
        const next = answers.shift();
        if (!next) throw new Error(`unscripted request: ${init?.method} ${String(input)}`);
        if (next instanceof Error) throw next;
        return next;
    }) as typeof fetch;
    return { calls, deps: { fetchImpl, sleepImpl: async () => undefined } };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const tokens = { current: async () => 'at', refresh: async () => 'at-2' };

const PROVIDERS: Array<[CalendarProvider, string, object, 'items' | 'value']> = [
    ['google-calendar', 'https://www.googleapis.com/calendar/v3/calendars', { summary: 'Inflect' }, 'items'],
    ['outlook-calendar', 'https://graph.microsoft.com/v1.0/me/calendars', { name: 'Inflect' }, 'value'],
];

describe('Google answers in pages', () => {
    const own = (t: ReturnType<typeof scripted>) => createOwnCalendar('google-calendar', { tokens, deps: t.deps });

    it('a page without an event that names a next one does not make it empty', async () => {
        const t = scripted([json(200, { kind: LISTING, nextPageToken: 'p 2' }), json(200, { kind: LISTING, items: [{ id: 'theirs' }] })]);
        await expect(own(t).deleteIfEmpty(ID)).resolves.toBe('not_empty');
        expect(t.calls.map((c) => c.method)).toEqual(['GET', 'GET']);
        expect(new URL(t.calls[1].url).searchParams.get('pageToken')).toBe('p 2');
        // The ids alone: what the person wrote there is not read.
        for (const c of t.calls) expect(new URL(c.url).searchParams.get('fields')).toBe('kind,items(id),nextPageToken');
    });

    it('is deleted after the last page was empty, and left alone when the pages do not end', async () => {
        const t = scripted([json(200, { kind: LISTING, nextPageToken: 'p2' }), json(200, { kind: LISTING }), new Response(null, { status: 204 })]);
        await expect(own(t).deleteIfEmpty(ID)).resolves.toBe('deleted');
        const endless = scripted(Array.from({ length: 20 }, () => json(200, { kind: LISTING, items: [], nextPageToken: 'more' })));
        await expect(own(endless).deleteIfEmpty(ID)).resolves.toBe('not_empty');
        expect(endless.calls.every((c) => c.method === 'GET')).toBe(true);
        expect(endless.calls.length).toBeLessThanOrEqual(10);
    });
});

describe('Outlook keeps the names of calendars apart', () => {
    const own = (t: ReturnType<typeof scripted>) => createOwnCalendar('outlook-calendar', { tokens, deps: t.deps });
    const taken = () => json(409, { error: { code: 'ErrorFolderExists', message: 'exists' } });

    it('a name the mailbox has is passed over for the next one, never taken over', async () => {
        const t = scripted([taken(), taken(), json(201, { id: ID })]);
        await expect(own(t).create()).resolves.toBe(ID);
        expect(t.calls.map((c) => c.body)).toEqual([{ name: 'Inflect' }, { name: 'Inflect 2' }, { name: 'Inflect 3' }]);
    });

    it('gives up after a bounded number of names, and at once for any other refusal', async () => {
        const all = scripted(Array.from({ length: MAX_CALENDAR_NAMES + 3 }, taken));
        await expect(own(all).create()).rejects.toBeInstanceOf(CalendarWriteError);
        expect(all.calls).toHaveLength(MAX_CALENDAR_NAMES);
        const other = scripted([json(409, { error: { code: 'ErrorSomethingElse' } })]);
        await expect(own(other).create()).rejects.toBeInstanceOf(CalendarWriteError);
        expect(other.calls).toHaveLength(1);
    });

    it('a page that names a next one is not an empty calendar', async () => {
        const t = scripted([json(200, { value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' })]);
        await expect(own(t).deleteIfEmpty(ID)).resolves.toBe('not_empty');
        expect(t.calls).toHaveLength(1);
    });
});

describe.each(PROVIDERS)('%s', (provider, base, named, list) => {
    const own = (t: ReturnType<typeof scripted>) => createOwnCalendar(provider, { tokens, deps: t.deps });

    it('makes a calendar called Inflect and answers its id', async () => {
        const t = scripted([json(200, { id: ID })]);
        await expect(own(t).create()).resolves.toBe(ID);
        expect(t.calls).toEqual([{ method: 'POST', url: base, body: named, prefer: null }]);
    });

    it.each([
        ['no answer', new Error('socket hang up')],
        ['a server error', json(503, {})],
    ])('a creation that ended with %s is not sent again: there might be two', async (_label, failure) => {
        const t = scripted([failure]);
        await expect(own(t).create()).rejects.toBeInstanceOf(UnansweredCreateError);
        expect(t.calls).toHaveLength(1);
    });

    it('a creation the provider throttled is sent again: it did nothing', async () => {
        const t = scripted([json(429, {}), json(200, { id: ID })]);
        await expect(own(t).create()).resolves.toBe(ID);
    });

    it('a refused creation says so', async () => {
        await expect(own(scripted([json(400, {})])).create()).rejects.toBeInstanceOf(CalendarWriteError);
        await expect(own(scripted([json(401, {}), json(401, {})])).create()).rejects.toBeInstanceOf(IntegrationAuthError);
    });

    it('is there, or is not', async () => {
        const t = scripted([json(200, { id: ID })]);
        await expect(own(t).exists(ID)).resolves.toBe(true);
        expect(t.calls[0]).toMatchObject({ method: 'GET', url: `${base}/${IN_PATH}` });
        await expect(own(scripted([json(404, {})])).exists(ID)).resolves.toBe(false);
        await expect(own(scripted([json(410, {})])).exists(ID)).resolves.toBe(false);
    });

    it('is deleted when nothing is in it', async () => {
        const t = scripted([json(200, { kind: LISTING, [list]: [] }), new Response(null, { status: 204 })]);
        await expect(own(t).deleteIfEmpty(ID)).resolves.toBe('deleted');
        expect(t.calls.map((c) => c.method)).toEqual(['GET', 'DELETE']);
        expect(t.calls[1].url).toBe(`${base}/${IN_PATH}`);
    });

    it("is kept with an event of the person's own in it", async () => {
        const t = scripted([json(200, { kind: LISTING, [list]: [{ id: 'theirs' }] })]);
        await expect(own(t).deleteIfEmpty(ID)).resolves.toBe('not_empty');
        expect(t.calls).toHaveLength(1);
    });

    it('is not deleted on an answer that cannot be read', async () => {
        const t = scripted([json(200, { something: 'else' })]);
        await expect(own(t).deleteIfEmpty(ID)).rejects.toBeInstanceOf(CalendarWriteError);
        expect(t.calls).toHaveLength(1);
    });

    it('is gone when the person deleted it, before the question or after it', async () => {
        await expect(own(scripted([json(404, {})])).deleteIfEmpty(ID)).resolves.toBe('gone');
        await expect(own(scripted([json(200, { kind: LISTING, [list]: [] }), json(404, {})])).deleteIfEmpty(ID)).resolves.toBe('gone');
    });
});

/**
 * The calendar Inflect makes for itself in a person's Google or Microsoft
 * account (owner decision 856): one, named "Inflect", that holds everything the
 * product pushes for the person, their compliance deadlines and, where a module
 * offers it, their work items.
 *
 * ═══ WHY ONE OF ITS OWN ═══
 *
 * Google then has to be asked for `calendar.app.created` alone: a permission
 * for the calendars this app created and no other, so nothing else of the
 * person's calendars can be read or written with the token. The person can
 * hide, colour or share the calendar as a whole, and taking Inflect out of
 * their account leaves nothing behind. Microsoft has no such permission; there
 * the calendar is a place, not a boundary.
 *
 * ═══ IT IS DELETED ONLY WHEN IT IS EMPTY ═══
 *
 * A person may write events of their own into it. So the pushed events are
 * removed one by one, by the records of them, and the calendar goes only when
 * nothing is left in it.
 *
 * A listing without an event is not yet an empty calendar: a provider may
 * answer a page that holds none and name a next one (Google does so for a
 * calendar whose events were just deleted). The pages are followed, and a
 * calendar that is not known to be empty is left alone.
 *
 * A creation is sent once (`createOnce`): one that got no answer may have made
 * the calendar, and a second would leave the person with two.
 *
 * ═══ OUTLOOK KEEPS NAMES APART ═══
 *
 * A mailbox may hold a calendar "Inflect" already: another workspace's, or one
 * the person kept because their own events are in it. Outlook then refuses the
 * name (`ErrorFolderExists`), and the calendar is made as "Inflect 2" and so on.
 * The one that is there is never taken over by its name: whose it is, only the
 * id recorded in the workspace says.
 *
 * @module integrations/providers/calendar/own-calendar
 */
import { graphHeaders } from '@/lib/http/graph-headers';

import { IntegrationTerminalError } from '../../http-resilience';
import {
    CalendarWriteError,
    createCalendarSend,
    createOnce,
    isGoneStatus,
    readErrorCode,
    readEventId,
    type CalendarAccessTokens,
    type CalendarHttpDeps,
} from './calendar-http';
import { googleQuotaAsThrottle } from './google-writer';
import type { CalendarProvider } from './token';

/** The calendar's name at the provider. The person may rename it: it is found by its id. */
export const INFLECT_CALENDAR_NAME = 'Inflect';
/** How many names a creation tries where the provider keeps names apart. */
export const MAX_CALENDAR_NAMES = 9;
/** What Google is asked for of a listing: that it is one, the events' ids, and the next page. */
const GOOGLE_LISTING = 'kind,items(id),nextPageToken';
const GOOGLE_LISTING_KIND = 'calendar#events';
/** Pages without an event that are followed before a calendar counts as not known to be empty. */
const MAX_EMPTY_PAGES = 10;

export const GOOGLE_CALENDARS_URL = 'https://www.googleapis.com/calendar/v3/calendars';
export const GRAPH_CALENDARS_URL = 'https://graph.microsoft.com/v1.0/me/calendars';

export type OwnCalendarRemoval = 'deleted' | 'not_empty' | 'gone';

export interface OwnCalendar {
    /** Make the calendar and answer its id. */
    create(): Promise<string>;
    /** Whether it is still there. */
    exists(calendarId: string): Promise<boolean>;
    /** Delete it if nothing is left in it. */
    deleteIfEmpty(calendarId: string): Promise<OwnCalendarRemoval>;
}

export function createOwnCalendar(
    provider: CalendarProvider,
    opts: { tokens: CalendarAccessTokens; deps?: CalendarHttpDeps },
): OwnCalendar {
    const google = provider === 'google-calendar';
    const send = createCalendarSend({
        tokens: opts.tokens,
        authHeaders: google ? undefined : (token) => graphHeaders(token),
        wrapTransport: (inner) => createOnce(google ? googleQuotaAsThrottle(inner) : inner),
        deps: opts.deps,
    });
    const base = google ? GOOGLE_CALENDARS_URL : GRAPH_CALENDARS_URL;

    /** Null when the provider says that what was named does not exist: thrown for a 404, answered for a 410. */
    async function unlessGone(method: 'GET' | 'DELETE', url: string): Promise<Response | null> {
        try {
            const res = await send(method, url);
            return isGoneStatus(res.status) ? null : res;
        } catch (err) {
            if (err instanceof IntegrationTerminalError && isGoneStatus(err.status)) return null;
            throw err;
        }
    }

    return {
        async create() {
            for (let n = 1; ; n += 1) {
                const name = n === 1 ? INFLECT_CALENDAR_NAME : `${INFLECT_CALENDAR_NAME} ${n}`;
                const res = await send('POST', base, google ? { summary: name } : { name });
                if (res.ok) return readEventId(res, 'create (the calendar)');
                const taken = !google && (await readErrorCode(res)) === 'ErrorFolderExists';
                if (!taken || n >= MAX_CALENDAR_NAMES) throw new CalendarWriteError('create (the calendar)', res.status);
            }
        },

        async exists(calendarId) {
            const res = await unlessGone('GET', `${base}/${encodeURIComponent(calendarId)}`);
            if (res === null) return false;
            if (!res.ok) throw new CalendarWriteError('read (the calendar)', res.status);
            return true;
        },

        async deleteIfEmpty(calendarId) {
            const one = `${base}/${encodeURIComponent(calendarId)}`;
            // Only the events' ids are asked for: what the person wrote there is not Inflect's to read.
            const listed = google ? `${one}/events?maxResults=250&showDeleted=false&fields=${encodeURIComponent(GOOGLE_LISTING)}` : `${one}/events?$top=1&$select=id`;
            let page = listed;
            for (let pages = 1; ; pages += 1) {
                const listing = await unlessGone('GET', page);
                if (listing === null) return 'gone';
                if (!listing.ok) throw new CalendarWriteError('list (the calendar)', listing.status);
                const body = (await listing.json().catch(() => null)) as { kind?: unknown; items?: unknown; value?: unknown; nextPageToken?: unknown; '@odata.nextLink'?: unknown } | null;
                // Asked for some fields alone, Google may leave `items` out of a page without one: what it is, `kind` says.
                const events = google ? (body?.kind === GOOGLE_LISTING_KIND ? (body.items ?? []) : null) : body?.value;
                // An answer that cannot be read says nothing about what is in the calendar.
                if (!Array.isArray(events)) throw new CalendarWriteError('list (the calendar)', listing.status);
                if (events.length > 0) return 'not_empty';
                if (!body?.nextPageToken && !body?.['@odata.nextLink']) break;
                if (typeof body.nextPageToken !== 'string' || pages >= MAX_EMPTY_PAGES) return 'not_empty';
                page = `${listed}&pageToken=${encodeURIComponent(body.nextPageToken)}`;
            }
            const deleted = await unlessGone('DELETE', one);
            if (deleted === null) return 'gone';
            if (!deleted.ok) throw new CalendarWriteError('delete (the calendar)', deleted.status);
            return 'deleted';
        },
    };
}

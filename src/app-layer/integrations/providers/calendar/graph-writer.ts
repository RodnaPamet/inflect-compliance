/**
 * The Microsoft Graph v1.0 writer (#5937 step 2).
 *
 * Writes to ONE calendar, named by its caller: the calendar "Inflect" that
 * Inflect made in the signed-in person's mailbox (`own-calendar.ts`), under the
 * delegated `Calendars.ReadWrite` they hold. With none named it is their default
 * calendar (`/me/events`), where the push wrote until owner decision 856, and
 * that only to take what is still there out. An event is changed and deleted by
 * its own id, whichever calendar it is in. See `docs/calendar-push-design.md`,
 * "The CalendarWriter contract".
 *
 * ═══ GRAPH DOES NOT TAKE A CALLER-CHOSEN EVENT ID ═══
 *
 * Its equivalent is `transactionId`: "a custom identifier specified by a client
 * app for the server to avoid redundant POST operations in case of client
 * retries to create the same event". Every request also sends
 * `Prefer: IdType="ImmutableId"`, so the id Graph returns stays valid when the
 * person moves the event between calendars or folders.
 *
 * ═══ A DUPLICATE transactionId — UNVERIFIED AGAINST A REAL MAILBOX ═══
 *
 * Microsoft's documentation says Graph de-duplicates on `transactionId`; it
 * does not say what the answer to the duplicate POST looks like. This was
 * written WITHOUT access to a real mailbox, so it handles every shape the
 * answer could plausibly take rather than the one it does take:
 *
 *   2xx with an id            → that is the event (the original, or a new one
 *                               if Graph did not de-duplicate after all).
 *   409, or 400 whose error   → the event exists. It is FOUND by the
 *   code names a duplicate      single-value extended property every insert
 *                               carries (`singleValueExtendedProperties`,
 *                               value = our client id), which `$filter` on
 *                               extended properties is documented to support.
 *                               Found → its id. Not found → Graph remembers
 *                               a DELETED event under that id (a finished
 *                               deadline reopened, a reconnect), so it is
 *                               created under a derived id, at most three
 *                               times in one call; past that, a per-event
 *                               failure retried by the next run.
 *
 * The id sent is made from our client id and the calendar's (`clientEventIdIn`),
 * so an event that goes into another calendar than before is new to Graph.
 *
 * Which of these Graph actually answers is an OPEN item of #5937, to be
 * recorded against a real mailbox; see the design note. Every answer is
 * written as a `calendar.vendor_observation` line (`vendor-observation.ts`),
 * and a 2xx whose event Graph created EARLIER than the request is told apart
 * from a new one (`graph.insert_existing`), so the owner's run of
 * `docs/runbooks/calendar-vendor-verification.md` settles it from counts.
 *
 * ═══ THE OTHER ANSWERS ═══
 *
 *   patch   404 → the event is gone; it is created again under
 *                 `recreatedClientEventId(old id)` and the sweep records the
 *                 new id. (An event the person deleted by hand is in Deleted
 *                 Items, where an immutable id may still resolve; what a patch
 *                 there does is unverified for the same reason as above.)
 *   delete  204 → done. 404 / 410 → already gone, also done.
 *   insert  404 → the CALENDAR is gone: the person deleted it. That is
 *                 `CalendarGoneError`, the connection's failure.
 *
 * ═══ WHAT THE EVENT CARRIES ═══
 *
 * An all-day event on the deadline's date (`isAllDay`, midnight to midnight);
 * the title as `subject`; the detail line and a link as a plain-text `body`;
 * `showAs: free`; `sensitivity: private`; Outlook's default reminder (nothing
 * sent); no attendees, no location.
 *
 * @module integrations/providers/calendar/graph-writer
 */
import type { CalendarWriter } from '@/app-layer/usecases/calendar-reconcile-sweep';
import type { PushableEvent } from '@/app-layer/usecases/calendar-event-reconcile';
import { IntegrationTerminalError } from '../../http-resilience';
import { graphHeaders } from '@/lib/http/graph-headers';
import {
    allDaySpan,
    CalendarGoneError,
    CalendarWriteError,
    clientEventIdIn,
    createCalendarSend,
    isGoneStatus,
    MAX_RECREATE_DEPTH,
    readErrorCode,
    readEventBody,
    recreatedClientEventId,
    refusedAsDuplicate,
    type CalendarAccessTokens,
    type CalendarHttpDeps,
} from './calendar-http';
import { allDayDateShape, createdBeforeAnswer, observeCalendarVendor } from './vendor-observation';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const ANY_EVENT_URL = `${GRAPH}/me/events`;

/**
 * The single-value extended property naming the event as Inflect's. A fixed
 * property-set GUID that is Inflect's own; the value is our client event id,
 * which is also what finds the event after a duplicate insert.
 */
export const GRAPH_MARKER_PROPERTY_ID = 'String {8d3c5a1e-4f27-4b9a-9e61-2c7f0b3d5a84} Name inflectEventId';

export function createGraphCalendarWriter(opts: {
    tokens: CalendarAccessTokens;
    /** The calendar written to; null is the person's default one. */
    calendarId: string | null;
    deps?: CalendarHttpDeps;
}): CalendarWriter {
    const eventsUrl = opts.calendarId === null ? ANY_EVENT_URL : `${GRAPH}/me/calendars/${encodeURIComponent(opts.calendarId)}/events`;
    const send = createCalendarSend({
        tokens: opts.tokens,
        authHeaders: (token) => graphHeaders(token, { Prefer: 'IdType="ImmutableId"' }),
        deps: opts.deps,
    });

    async function insert(clientEventId: string, event: PushableEvent, depth = 0): Promise<{ remoteEventId: string }> {
        let res: Response;
        try {
            res = await send('POST', eventsUrl, {
                ...graphEventBody(event),
                transactionId: clientEventId,
                singleValueExtendedProperties: [{ id: GRAPH_MARKER_PROPERTY_ID, value: clientEventId }],
            });
        } catch (err) {
            if (err instanceof IntegrationTerminalError) observeCalendarVendor({ operation: 'graph.insert', status: err.status });
            if (opts.calendarId !== null && err instanceof IntegrationTerminalError && isGoneStatus(err.status)) throw new CalendarGoneError();
            throw err;
        }
        if (res.ok) {
            const { id, body } = await readEventBody(res);
            observeCalendarVendor({
                // A 2xx answer to a REPEATED transactionId is indistinguishable
                // from a new event by its status; its age tells them apart.
                operation: createdBeforeAnswer(body.createdDateTime, res.headers.get('date'))
                    ? 'graph.insert_existing'
                    : 'graph.insert',
                status: res.status,
                dateShape: allDayDateShape(allDaySpan(event.startsAt).date, body.start),
            });
            if (id === null) throw new CalendarWriteError('insert (no event id in the answer)', res.status);
            return { remoteEventId: id };
        }
        const code = await readErrorCode(res);
        if (refusedAsDuplicate(res.status, code)) {
            observeCalendarVendor({ operation: 'graph.insert_duplicate', status: res.status, code });
            const found = await findByClientEventId(clientEventId);
            if (found) return { remoteEventId: found };
            // Graph refused the transactionId and no event in the calendar
            // carries it: the event it remembers was deleted (by Inflect,
            // after a finished deadline or a disconnect, or by hand). Create it
            // under a derived id, at most MAX_RECREATE_DEPTH times in one call,
            // so a chain of remembered ids is a per-event failure retried next
            // run rather than a loop. Until #5957 this threw, and the event
            // never came back.
            if (depth >= MAX_RECREATE_DEPTH) throw new CalendarWriteError('insert (duplicate not found)', res.status);
            return insert(recreatedClientEventId(clientEventId), event, depth + 1);
        }
        observeCalendarVendor({ operation: 'graph.insert', status: res.status, code });
        if (opts.calendarId !== null && isGoneStatus(res.status)) throw new CalendarGoneError();
        throw new CalendarWriteError('insert', res.status);
    }

    async function findByClientEventId(clientEventId: string): Promise<string | null> {
        // Single quotes inside an OData string literal are doubled. Our ids are
        // hex, so this is belt and braces.
        const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;
        const filter =
            `singleValueExtendedProperties/Any(ep: ep/id eq ${literal(GRAPH_MARKER_PROPERTY_ID)}` +
            ` and ep/value eq ${literal(clientEventId)})`;
        const url = `${eventsUrl}?$filter=${encodeURIComponent(filter)}&$select=id&$top=1`;
        const res = await send('GET', url);
        if (!res.ok) {
            observeCalendarVendor({ operation: 'graph.duplicate_not_found', status: res.status, code: await readErrorCode(res) });
            return null;
        }
        const body = (await res.json().catch(() => null)) as { value?: Array<{ id?: unknown }> } | null;
        const id = body?.value?.[0]?.id;
        const found = typeof id === 'string' && id.length > 0 ? id : null;
        observeCalendarVendor({ operation: found ? 'graph.duplicate_found' : 'graph.duplicate_not_found', status: res.status });
        return found;
    }

    return {
        insert: ({ clientEventId, event }) => insert(opts.calendarId === null ? clientEventId : clientEventIdIn(opts.calendarId, clientEventId), event),

        async patch({ remoteEventId, event }) {
            let res: Response;
            try {
                res = await send('PATCH', eventUrl(remoteEventId), graphEventBody(event));
            } catch (err) {
                // A 404 arrives THROWN by the resilient layer, with no body.
                if (err instanceof IntegrationTerminalError) observeCalendarVendor({ operation: 'graph.patch', status: err.status });
                if (err instanceof IntegrationTerminalError && isGoneStatus(err.status)) {
                    return insert(recreatedClientEventId(remoteEventId), event);
                }
                throw err;
            }
            // Every answer, a 2xx included: for an event the person deleted by
            // hand, a 2xx is the open item's bad case (the id still resolves in
            // Deleted Items, and the patch does not put it back).
            observeCalendarVendor({ operation: 'graph.patch', status: res.status, code: res.ok ? null : await readErrorCode(res) });
            if (isGoneStatus(res.status)) return insert(recreatedClientEventId(remoteEventId), event);
            if (!res.ok) throw new CalendarWriteError('update', res.status);
            return { remoteEventId };
        },

        async remove({ remoteEventId }) {
            let res: Response;
            try {
                res = await send('DELETE', eventUrl(remoteEventId));
            } catch (err) {
                if (err instanceof IntegrationTerminalError && isGoneStatus(err.status)) return;
                throw err;
            }
            if (isGoneStatus(res.status)) return;
            if (!res.ok) throw new CalendarWriteError('delete', res.status);
        },
    };
}

function eventUrl(remoteEventId: string): string {
    return `${ANY_EVENT_URL}/${encodeURIComponent(remoteEventId)}`;
}

/** The fields an insert and a patch both send. */
export function graphEventBody(event: PushableEvent): Record<string, unknown> {
    const { date, nextDate } = allDaySpan(event.startsAt);
    return {
        subject: event.title,
        body: { contentType: 'text', content: event.description ?? '' },
        start: { dateTime: `${date}T00:00:00`, timeZone: 'UTC' },
        end: { dateTime: `${nextDate}T00:00:00`, timeZone: 'UTC' },
        isAllDay: true,
        showAs: 'free',
        sensitivity: 'private',
    };
}

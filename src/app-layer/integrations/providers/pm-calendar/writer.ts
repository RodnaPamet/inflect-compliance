/**
 * What calendar sync asks of a provider (Islestone module A18a; Islestone's
 * `providers/calendar/writer.ts`, sub-phase 3.3b, same licensor; its ADR 0011
 * §3), and the two writers behind it: Google Calendar v3 and Microsoft Graph
 * v1.0.
 *
 * The calendar is the connection's, "Inflect" (owner decision 856): Platform makes
 * it, and deletes it when nothing is left in it (`../calendar/own-calendar.ts`).
 * Platform's own writers (`../calendar/{google,graph}-writer.ts`) put a deadline
 * into it and never read an event's version back; the module searches it and
 * records each event's version for the read-back. So the writers are the module's
 * and every request goes through Platform's HTTP layer (`provider-http.ts`).
 *
 * Every event is the same shape on both (decision 229): an all-day event on the
 * due date (the end exclusive, the next day), its summary the title, its
 * description one absolute link and nothing else, private, free, no location,
 * attendees or reminder overrides, and a private extended property holding
 * Islestone's client id so its own events can be found again. Server-only.
 */
import type { CalendarProvider } from '@prisma/client';

import { nextDay, type DesiredSyncedEvent } from '@/app-layer/domain/pm/calendar-sync';

import { CalendarGoneError, clientEventIdIn, MAX_RECREATE_DEPTH, recreatedClientEventId, refusedAsDuplicate } from '../calendar/calendar-http';
import { ProviderHttpError } from './errors';
import { GOOGLE_CALENDAR_API, GRAPH_API, type ProviderRequest } from './provider-http';

/** The extended property's name (Google) and Graph's property set id with it. */
export const CLIENT_ID_PROPERTY = 'islestone';
export const GRAPH_PROPERTY_ID = 'String {5f0b2c3e-7a41-4d6b-9e58-1c2d3a4b5c6d} Name islestone';

export interface FoundEvent {
    remoteEventId: string;
    remoteVersion: string | null;
    /** Google keeps a deleted event's id reserved; such an event is restored, never inserted again. */
    cancelled: boolean;
}

export interface CalendarWriter {
    find(calendarId: string, clientEventId: string): Promise<FoundEvent | null>;
    /**
     * Inserts with the client id; a duplicate is found and adopted, never inserted twice.
     * `replaces` is the event that was there and is gone. `CalendarGoneError` when the calendar is gone.
     */
    insert(calendarId: string, clientEventId: string, event: DesiredSyncedEvent, opts?: { replaces?: string }): Promise<{ remoteEventId: string; remoteVersion: string | null }>;
    patch(calendarId: string, remoteEventId: string, clientEventId: string, event: DesiredSyncedEvent, opts?: { restore?: boolean }): Promise<{ remoteVersion: string | null } | 'gone'>;
    /** A missing event (404, 410) counts as removed. */
    remove(calendarId: string, remoteEventId: string): Promise<void>;
}

const enc = encodeURIComponent;

function str(v: unknown): string | null {
    return typeof v === 'string' && v ? v : null;
}

// ─── Google Calendar v3 ─────────────────────────────────────────────

export function googleEventBody(clientEventId: string, event: DesiredSyncedEvent): Record<string, unknown> {
    return {
        summary: event.title,
        description: event.link,
        start: { date: event.dueDate },
        end: { date: nextDay(event.dueDate) },
        transparency: 'transparent',
        visibility: 'private',
        extendedProperties: { private: { [CLIENT_ID_PROPERTY]: clientEventId } },
    };
}

export function googleWriter(request: ProviderRequest): CalendarWriter {
    const writer: CalendarWriter = {
        async find(calendarId, clientEventId) {
            const q = new URLSearchParams({ privateExtendedProperty: `${CLIENT_ID_PROPERTY}=${clientEventId}`, showDeleted: 'true', maxResults: '5' });
            const res = await request('GET', `${GOOGLE_CALENDAR_API}/calendars/${enc(calendarId)}/events?${q.toString()}`);
            if (res.status === 404) throw new CalendarGoneError();
            if (!res.ok) throw new ProviderHttpError(res.status);
            const items = (res.json as { items?: unknown } | null)?.items;
            const first = Array.isArray(items) ? (items as Array<{ id?: unknown; etag?: unknown; status?: unknown }>).find((i) => str(i.id)) : undefined;
            if (!first) return null;
            return { remoteEventId: str(first.id)!, remoteVersion: str(first.etag), cancelled: first.status === 'cancelled' };
        },
        async insert(calendarId, clientEventId, event) {
            const res = await request('POST', `${GOOGLE_CALENDAR_API}/calendars/${enc(calendarId)}/events`, { id: clientEventId, ...googleEventBody(clientEventId, event) });
            // The calendar itself is gone (decision 232): the connection's, not the event's.
            if (res.status === 404) throw new CalendarGoneError();
            if (res.status === 409) {
                // The id exists already: an earlier insert went through, or a
                // deleted event keeps its id reserved. Adopt it with this content.
                const found = await writer.find(calendarId, clientEventId);
                if (!found) throw new ProviderHttpError(409);
                const patched = await writer.patch(calendarId, found.remoteEventId, clientEventId, event, { restore: found.cancelled });
                if (patched === 'gone') throw new ProviderHttpError(409);
                return { remoteEventId: found.remoteEventId, remoteVersion: patched.remoteVersion };
            }
            const id = str((res.json as { id?: unknown } | null)?.id);
            if (!res.ok || !id) throw new ProviderHttpError(res.status);
            return { remoteEventId: id, remoteVersion: str((res.json as { etag?: unknown }).etag) };
        },
        async patch(calendarId, remoteEventId, clientEventId, event, opts) {
            const body = { ...googleEventBody(clientEventId, event), ...(opts?.restore ? { status: 'confirmed' } : {}) };
            const res = await request('PATCH', `${GOOGLE_CALENDAR_API}/calendars/${enc(calendarId)}/events/${enc(remoteEventId)}`, body);
            if (res.status === 404 || res.status === 410) return 'gone';
            if (!res.ok) throw new ProviderHttpError(res.status);
            return { remoteVersion: str((res.json as { etag?: unknown } | null)?.etag) };
        },
        async remove(calendarId, remoteEventId) {
            const res = await request('DELETE', `${GOOGLE_CALENDAR_API}/calendars/${enc(calendarId)}/events/${enc(remoteEventId)}`);
            if (res.ok || res.status === 404 || res.status === 410) return;
            throw new ProviderHttpError(res.status);
        },
    };
    return writer;
}

// ─── Microsoft Graph v1.0 ───────────────────────────────────────────

export function graphEventBody(event: DesiredSyncedEvent): Record<string, unknown> {
    return {
        subject: event.title,
        body: { contentType: 'text', content: event.link },
        start: { dateTime: `${event.dueDate}T00:00:00`, timeZone: 'UTC' },
        end: { dateTime: `${nextDay(event.dueDate)}T00:00:00`, timeZone: 'UTC' },
        isAllDay: true,
        sensitivity: 'private',
        showAs: 'free',
    };
}

/** Graph's error code in an answer's body, or null. */
function graphErrorCode(json: unknown): string | null {
    return str((json as { error?: { code?: unknown } } | null)?.error?.code);
}

export function graphWriter(request: ProviderRequest): CalendarWriter {
    const writer: CalendarWriter = {
        async find(calendarId, clientEventId) {
            const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${GRAPH_PROPERTY_ID}' and ep/value eq '${clientEventId}')`;
            const q = new URLSearchParams({ $filter: filter, $select: 'id,changeKey', $top: '1' });
            const res = await request('GET', `${GRAPH_API}/me/calendars/${enc(calendarId)}/events?${q.toString()}`);
            if (res.status === 404) throw new CalendarGoneError();
            if (!res.ok) throw new ProviderHttpError(res.status);
            const value = (res.json as { value?: unknown } | null)?.value;
            const first = Array.isArray(value) ? (value as Array<{ id?: unknown; changeKey?: unknown }>).find((v) => str(v.id)) : undefined;
            return first ? { remoteEventId: str(first.id)!, remoteVersion: str(first.changeKey), cancelled: false } : null;
        },
        async insert(calendarId, clientEventId, event, opts) {
            // `transactionId` makes Graph refuse a redundant create on a retry. It may remember one whose
            // event was deleted since, so an event made again goes under an id derived from the one before,
            // as in Platform's writer. What finds the event is the property, which stays the client id.
            let transactionId = opts?.replaces ? recreatedClientEventId(opts.replaces) : clientEventIdIn(calendarId, clientEventId);
            for (let attempt = 0; ; attempt += 1) {
                const res = await request('POST', `${GRAPH_API}/me/calendars/${enc(calendarId)}/events`, {
                    ...graphEventBody(event),
                    transactionId,
                    singleValueExtendedProperties: [{ id: GRAPH_PROPERTY_ID, value: clientEventId }],
                });
                if (res.status === 404) throw new CalendarGoneError();
                if (attempt < MAX_RECREATE_DEPTH && refusedAsDuplicate(res.status, graphErrorCode(res.json))) {
                    const found = await writer.find(calendarId, clientEventId);
                    const patched = found ? await writer.patch(calendarId, found.remoteEventId, clientEventId, event) : 'gone';
                    if (found && patched !== 'gone') return { remoteEventId: found.remoteEventId, remoteVersion: patched.remoteVersion };
                    transactionId = recreatedClientEventId(transactionId);
                    continue;
                }
                const id = str((res.json as { id?: unknown } | null)?.id);
                if (!res.ok || !id) throw new ProviderHttpError(res.status);
                return { remoteEventId: id, remoteVersion: str((res.json as { changeKey?: unknown }).changeKey) };
            }
        },
        async patch(_calendarId, remoteEventId, _clientEventId, event) {
            const res = await request('PATCH', `${GRAPH_API}/me/events/${enc(remoteEventId)}`, graphEventBody(event));
            if (res.status === 404 || res.status === 410) return 'gone';
            if (!res.ok) throw new ProviderHttpError(res.status);
            return { remoteVersion: str((res.json as { changeKey?: unknown } | null)?.changeKey) };
        },
        async remove(_calendarId, remoteEventId) {
            const res = await request('DELETE', `${GRAPH_API}/me/events/${enc(remoteEventId)}`);
            if (res.ok || res.status === 404 || res.status === 410) return;
            throw new ProviderHttpError(res.status);
        },
    };
    return writer;
}

export function writerFor(provider: CalendarProvider, request: ProviderRequest): CalendarWriter {
    return provider === 'GOOGLE' ? googleWriter(request) : graphWriter(request);
}

/**
 * How the PM module's calendar sync talks to Google and Microsoft (Islestone
 * module A18a; Islestone's `providers/calendar/provider-http.ts`, sub-phase
 * 3.3b, same licensor).
 *
 * Every request goes out through Platform's `createCalendarSend`: bounded,
 * retried once within its small budget, its bearer token from the connection
 * and refreshed once on a 401, a 401 or 403 raised as `IntegrationAuthError`
 * (terminal for the connection), a throttle as `IntegrationRateLimitedError`,
 * and Google's quota 403 read as the throttle it is. What this file adds is
 * Islestone's: the request goes to one of two FIXED origins, checked before it
 * is sent, so a path built from a provider's identifier can never point
 * elsewhere; the body is read through a cap; and the other statuses come back
 * as an answer, because a 404 means something different for an event, a
 * calendar and a delete. A server error is `ProviderHttpError`: one event's
 * failure, never the connection's. A creation (POST) that failed without an
 * answer is not sent again inside the call (`createOnce`): the provider may
 * have made the event, and Google does not promise to refuse its id a second
 * time, so only the next run, which looks it up first, may try again.
 *
 * No server-supplied URL is followed here: Graph's `@odata.nextLink` goes
 * through `provider-next-link.ts`. Nothing of a provider's body reaches an
 * error message or a log line. Server-only.
 */
import type { CalendarProvider } from '@prisma/client';

import { graphHeaders } from '@/lib/http/graph-headers';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';

import { IntegrationAuthError, IntegrationRateLimitedError, IntegrationTerminalError } from '../../http-resilience';
import { createCalendarSend, type CalendarAccessTokens, type CalendarHttpDeps } from '../calendar/calendar-http';
import { googleQuotaAsThrottle } from '../calendar/google-writer';
import { ProviderHttpError } from './errors';

export const CALENDAR_PROVIDER_ORIGINS: Readonly<Record<CalendarProvider, string>> = {
    GOOGLE: 'https://www.googleapis.com',
    MICROSOFT: 'https://graph.microsoft.com',
};

/** The two calendar APIs, on those origins. */
export const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
export const GRAPH_API = 'https://graph.microsoft.com/v1.0';

/** A calendar answer is small JSON; anything larger is refused. */
export const PROVIDER_JSON_MAX_BYTES = 2 * 1024 * 1024;

/** Whether `url` is on `provider`'s fixed origin (https, no credentials, no port). */
export function providerUrlAllowed(provider: CalendarProvider, url: string): boolean {
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return false;
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    return u.origin === CALENDAR_PROVIDER_ORIGINS[provider];
}

export interface ProviderResponse {
    status: number;
    ok: boolean;
    /** The parsed JSON body, or null for an empty or non-JSON one. */
    json: unknown;
}

export type ProviderRequest = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<ProviderResponse>;

/** Read a provider's answer once: a capped body and its JSON. */
export async function readProviderResponse(res: Response): Promise<ProviderResponse> {
    const text = res.status === 204 ? '' : await readCappedBody(res, PROVIDER_JSON_MAX_BYTES);
    let json: unknown = null;
    if (text) {
        try {
            json = JSON.parse(text) as unknown;
        } catch {
            json = null;
        }
    }
    return { status: res.status, ok: res.ok, json };
}

/** Graph's headers, its times asked in UTC. */
const graphRequestHeaders = (accessToken: string) => graphHeaders(accessToken, { Prefer: 'outlook.timezone="UTC"' });

/** A creation whose result is unknown: terminal inside the call, whatever the failure. */
class UnansweredCreateError extends IntegrationTerminalError {
    constructor(readonly failure: unknown) {
        super(0, 'calendar create');
        this.name = 'UnansweredCreateError';
    }
}

/** A POST is retried by Platform's layer only where the provider said it did nothing (a throttle, a refused token). */
function createOnce(inner: typeof fetch): typeof fetch {
    return async (input, init) => {
        if (init?.method !== 'POST') return inner(input, init);
        let res: Response;
        try {
            res = await inner(input, init);
        } catch (err) {
            throw new UnansweredCreateError(err);
        }
        if (res.status >= 500) throw new UnansweredCreateError(new ProviderHttpError(res.status));
        return res;
    };
}

/** The requests of one connection, or of a token not stored yet. */
export function providerRequests(provider: CalendarProvider, tokens: CalendarAccessTokens, deps?: CalendarHttpDeps): ProviderRequest {
    const send = createCalendarSend({
        tokens,
        // Google's is the default, a bearer token alone.
        authHeaders: provider === 'MICROSOFT' ? graphRequestHeaders : undefined,
        wrapTransport: (inner) => createOnce(provider === 'GOOGLE' ? googleQuotaAsThrottle(inner) : inner),
        deps,
    });
    return async (method, url, body) => {
        if (!providerUrlAllowed(provider, url)) throw new Error('A calendar provider request was refused: the host is not the provider’s fixed origin.');
        let res: Response;
        try {
            res = await send(method, url, body);
        } catch (err) {
            if (err instanceof UnansweredCreateError) throw err.failure;
            // Platform raises every terminal status; one that is not a refused credential is this caller's to read.
            if (err instanceof IntegrationTerminalError && !(err instanceof IntegrationAuthError)) return { status: err.status, ok: false, json: null };
            // An exhausted server error is raised as a rate limit there; here only a 429 stops the whole connection.
            if (err instanceof IntegrationRateLimitedError && err.lastStatus !== null && err.lastStatus >= 500) throw new ProviderHttpError(err.lastStatus);
            throw err;
        }
        return readProviderResponse(res);
    };
}

/**
 * Following a page link a calendar provider wrote (Islestone module A18b;
 * Islestone's `providers/calendar/provider-next-link.ts`, sub-phase 3.3c, same
 * licensor).
 *
 * Microsoft Graph pages `calendarView` by a full URL, `@odata.nextLink`, in its
 * answer: a server-supplied value, so it is never requested as written. It is
 * followed only when it is https on EXACTLY `https://graph.microsoft.com` (no
 * credentials, no port) under `/v1.0/`, and only over Platform's `safeFetch`
 * (private, loopback and metadata addresses refused, the DNS answer pinned, no
 * redirect), so a tampered answer cannot point the worker anywhere else. The
 * retry, the refused token and the reading of the answer are those of every
 * other calendar request (`provider-http.ts`). Google pages by token
 * (`nextPageToken`), which `reader.ts` puts into its own fixed-origin URL.
 *
 * `tests/guards/pm-calendar-sync-egress.test.ts` holds this file as the only
 * calendar sync module that names `safeFetch`. Server-only.
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';

import { DEFAULT_TIMEOUT_MS } from '../../bounded-fetch';
import type { CalendarAccessTokens } from '../calendar/calendar-http';
import { providerRequests, providerUrlAllowed, type ProviderResponse } from './provider-http';

/** Whether a provider's page link may be followed: Graph's origin exactly, its v1.0 path. */
export function nextLinkAllowed(url: string): boolean {
    return providerUrlAllowed('MICROSOFT', url) && new URL(url).pathname.startsWith('/v1.0/');
}

export class NextLinkRefusedError extends Error {
    constructor() {
        super('A calendar provider answered with a page link outside its own origin; the listing stops there.');
        this.name = 'NextLinkRefusedError';
    }
}

/** GET a Graph page link, pinned. */
export type FollowNextLink = (url: string) => Promise<ProviderResponse>;

export function nextLinkRequests(tokens: CalendarAccessTokens): FollowNextLink {
    const request = providerRequests('MICROSOFT', tokens, {
        fetchImpl: (input, init) => safeFetch(String(input), { ...init, signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) }),
    });
    return async (url) => {
        if (!nextLinkAllowed(url)) throw new NextLinkRefusedError();
        return request('GET', url);
    };
}

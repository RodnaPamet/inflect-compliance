/**
 * Calendar sync's HTTP edges (Islestone module A18a; Islestone's
 * `src/lib/calendar-sync/{http,callback}.ts`, sub-phase 3.3b, same licensor):
 * the deployment's switch as a 404 in front of every route, the sealed state
 * cookie's attributes, and where the callback sends the browser back, with an
 * outcome code from a closed list and the cookie cleared (single use).
 * Server-only.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { env } from '@/env';
import { notFound } from '@/lib/errors/types';
import { resolvePublicOrigin } from '@/lib/http/request-origin';

import { CONNECT_CALLBACK_PATH, CONNECT_STATE_COOKIE, STATE_MAX_AGE_MS } from './oauth-state';
import { isPmCalendarSyncOpen } from './switch';

export const CONNECT_OUTCOMES = ['connected', 'declined', 'failed', 'sync_off', 'not_authorised', 'no_refresh_token', 'refused', 'read_only'] as const;
export type ConnectCallbackOutcome = (typeof CONNECT_OUTCOMES)[number];

/** Closed (`PM_CALENDAR_SYNC`), a calendar sync route answers 404, before its permission check. */
export function whenCalendarSyncOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmCalendarSyncOpen()) throw notFound();
        return handler(req, ...rest);
    };
}

/** HttpOnly, `SameSite=Lax` (it survives the provider's redirect back), scoped to the callback, ten minutes. */
export function stateCookieOptions() {
    return {
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: env.NODE_ENV === 'production',
        path: CONNECT_CALLBACK_PATH,
        maxAge: Math.floor(STATE_MAX_AGE_MS / 1000),
    };
}

/** The absolute redirect URI: Platform's public origin, as its own calendar flow builds it, and the module's callback. */
export function calendarRedirectUri(req: NextRequest): string {
    return new URL(CONNECT_CALLBACK_PATH, resolvePublicOrigin(req)).toString();
}

/** A provider's `error` code, only when it has the shape of one; never `error_description`. */
export function providerErrorCode(raw: string | null): string | null {
    return raw && /^[a-z_]{1,64}$/.test(raw) ? raw : raw ? 'unrecognised' : null;
}

/** Back to a page of the product with the outcome, the state cookie cleared. */
export function redirectBack(req: NextRequest, path: string, outcome: ConnectCallbackOutcome): NextResponse {
    const url = new URL(path, resolvePublicOrigin(req));
    url.searchParams.set('calendar', outcome);
    const res = NextResponse.redirect(url);
    res.cookies.set(CONNECT_STATE_COOKIE, '', { path: CONNECT_CALLBACK_PATH, maxAge: 0 });
    return res;
}

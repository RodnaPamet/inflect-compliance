/**
 * The OAuth token lifecycle of the PM module's calendar sync (Islestone module
 * A18a; Islestone's `providers/calendar/token.ts`, sub-phase 3.3b, same
 * licensor; its ADR 0011 §6 and owner decisions 228, 236 and 237), over
 * Platform's own calendar token module: PKCE, the authorize URLs, the exchange,
 * the refresh and the persistence at rotation are Platform's.
 *
 * What stays the module's is the scope. Google is asked for
 * `calendar.app.created` alone (only the calendars the app created), where
 * Platform's push asks `calendar.events`; the refresh asks the same scope.
 * Microsoft has no such scope: `offline_access Calendars.ReadWrite`, Platform's
 * own. Never `openid`, `email` or `profile`, so the calendar token carries no
 * sign-in grant.
 *
 * No call to Google's revoke endpoint exists or may be added here (decision
 * 236: revoking one token may withdraw the person's whole grant to the shared
 * app, sign-in and Platform's own calendar push included). Tokens are destroyed
 * locally. Server-only.
 */
import type { CalendarProvider } from '@prisma/client';

import type { CalendarAccessTokens } from '../calendar/calendar-http';
import {
    buildCalendarAuthorizeUrl,
    exchangeCalendarCode,
    MICROSOFT_CALENDAR_SCOPES,
    refreshCalendarToken,
    resolveCalendarAccessToken,
    type CalendarProvider as PlatformCalendarProvider,
    type CalendarToken,
} from '../calendar/token';

export type { CalendarToken };

/** Decision 228. A widening is a reviewed diff here. */
export const PM_GOOGLE_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.app.created'] as const;

/** Platform's name of a provider: its sign-in app, its consent and its token endpoints are keyed by it. */
export const PLATFORM_PROVIDER: Readonly<Record<CalendarProvider, PlatformCalendarProvider>> = {
    GOOGLE: 'google-calendar',
    MICROSOFT: 'outlook-calendar',
};

/** The scopes a connection of `provider` asks for (stored on the connection). */
export function calendarScopesOf(provider: CalendarProvider): string[] {
    return provider === 'GOOGLE' ? [...PM_GOOGLE_CALENDAR_SCOPES] : [...MICROSOFT_CALENDAR_SCOPES];
}

/** Where a member goes to connect their own calendar. */
export function calendarAuthorizeUrl(opts: { provider: CalendarProvider; redirectUri: string; state: string; codeChallenge: string; entraTenantId?: string }): string {
    return buildCalendarAuthorizeUrl({ ...opts, provider: PLATFORM_PROVIDER[opts.provider], googleScopes: PM_GOOGLE_CALENDAR_SCOPES });
}

/** The first token pair, from the code and its PKCE verifier. */
export function exchangeConnectCode(opts: { provider: CalendarProvider; code: string; codeVerifier: string; redirectUri: string; entraTenantId?: string }): Promise<CalendarToken> {
    return exchangeCalendarCode({ ...opts, provider: PLATFORM_PROVIDER[opts.provider] });
}

/**
 * A connection's bearer tokens. A rotated pair is persisted at rotation, before
 * it is used (Microsoft retires the old refresh token), and the newest pair is
 * kept for the run, so a second refresh never uses a retired one.
 */
export function connectionTokens(
    initial: CalendarToken,
    opts: { provider: CalendarProvider; entraTenantId?: string; now?: () => number; persist: (token: CalendarToken) => Promise<void> },
): CalendarAccessTokens {
    const provider = PLATFORM_PROVIDER[opts.provider];
    let token = initial;
    const resolve = async (current: CalendarToken): Promise<string> => {
        const { accessToken } = await resolveCalendarAccessToken(
            current,
            { provider, entraTenantId: opts.entraTenantId },
            {
                now: opts.now,
                refresh: (refreshToken) => refreshCalendarToken({ provider, refreshToken, entraTenantId: opts.entraTenantId, googleScopes: PM_GOOGLE_CALENDAR_SCOPES }, { now: opts.now }),
                persist: async (next) => {
                    await opts.persist(next);
                    token = next;
                },
            },
        );
        return accessToken;
    };
    return {
        current: () => resolve(token),
        // An expiry in the past forces the refresh, whatever was recorded.
        refresh: () => resolve({ ...token, expiresAt: 0 }),
    };
}

/** The tokens of a pair just exchanged and not stored yet: used as they are, never refreshed. */
export function freshTokens(token: CalendarToken): CalendarAccessTokens {
    const use = async () => token.accessToken;
    return { current: use, refresh: use };
}

/** Parse a stored token blob; null when it is not one. */
export function parseCalendarToken(raw: string | null): CalendarToken | null {
    if (!raw) return null;
    try {
        const v = JSON.parse(raw) as Partial<CalendarToken>;
        if (typeof v.accessToken === 'string' && typeof v.refreshToken === 'string' && typeof v.expiresAt === 'number') {
            return { accessToken: v.accessToken, refreshToken: v.refreshToken, expiresAt: v.expiresAt };
        }
    } catch {
        // Not JSON: not a token.
    }
    return null;
}

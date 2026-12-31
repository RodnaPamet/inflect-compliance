/**
 * Calendar sync's request layer (Islestone module A18a; Islestone's
 * `tests/unit/calendar-sync/token-and-state.test.ts`, sub-phase 3.3b, same
 * licensor; its decisions 229 and 234), over Platform's transport: the statuses
 * told apart, a creation never sent twice inside a call, every request on its
 * provider's fixed origin, what an event carries, the switch, and the production
 * start-up check. The sign-in, its sealed flow and the token are Platform's
 * (owner decision 825): `tests/unit/calendar-token.test.ts`,
 * `calendar-connect-flow.test.ts` and `calendar-push-person.test.ts`.
 *
 * The providers are faked at the fetch seam: no request leaves the process.
 */
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { ProviderHttpError } from '@/app-layer/integrations/providers/pm-calendar/errors';
import { providerRequests, providerUrlAllowed } from '@/app-layer/integrations/providers/pm-calendar/provider-http';
import { googleEventBody, graphEventBody } from '@/app-layer/integrations/providers/pm-calendar/writer';
import { freshCalendarTokens } from '@/app-layer/usecases/calendar-connection-session';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { checkProductionPmCalendarSync } from '@/lib/security/startup-pm-calendar-sync-check';

const GOOGLE_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/c/events';
const realFetch = global.fetch;
let calls: Array<{ url: string; init: RequestInit }>;

function answer(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
    calls = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return respond(String(input), init ?? {});
    }) as typeof fetch;
}
/** Requests over a token used as it is, with no waiting between attempts. */
const requests = (provider: 'GOOGLE' | 'MICROSOFT', tokens = freshCalendarTokens({ accessToken: 'at', refreshToken: 'rt', expiresAt: 0 })) =>
    providerRequests(provider, tokens, { sleepImpl: async () => undefined });
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

beforeEach(() => fakeFetch(() => answer(200)));
afterEach(() => {
    global.fetch = realFetch;
});

describe('the request layer', () => {
    it('a 401 is retried once with a refreshed token, then terminal; a 403 is terminal; a 429 and a Google quota 403 are throttles', async () => {
        fakeFetch(() => answer(401));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toBeInstanceOf(IntegrationAuthError);
        expect(calls).toHaveLength(2);
        fakeFetch(() => answer(403));
        expect(await failure(requests('MICROSOFT')('GET', 'https://graph.microsoft.com/v1.0/me/calendars'))).toBeInstanceOf(IntegrationAuthError);
        fakeFetch(() => answer(429));
        expect(await failure(requests('MICROSOFT')('GET', 'https://graph.microsoft.com/v1.0/me/calendars'))).toBeInstanceOf(IntegrationRateLimitedError);
        fakeFetch(() => answer(403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toBeInstanceOf(IntegrationRateLimitedError);
    });

    it("a server error is one event's failure; a 404 and a 409 are answers", async () => {
        fakeFetch(() => answer(503));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toEqual(new ProviderHttpError(503));
        fakeFetch(() => answer(404));
        expect(await requests('GOOGLE')('GET', GOOGLE_EVENTS)).toMatchObject({ status: 404, ok: false });
        fakeFetch(() => answer(409));
        expect(await requests('GOOGLE')('POST', GOOGLE_EVENTS, {})).toMatchObject({ status: 409, ok: false });
    });

    it('a creation with no answer, or a server error for one, is sent once; a read and a change may be sent again', async () => {
        const dropped = () => {
            throw new TypeError('fetch failed: the connection dropped');
        };
        const sent: Record<string, number> = {};
        for (const method of ['POST', 'GET', 'PATCH'] as const) {
            fakeFetch(dropped);
            expect(await failure(requests('GOOGLE')(method, GOOGLE_EVENTS))).toBeInstanceOf(TypeError);
            sent[method] = calls.length;
        }
        expect(sent).toEqual({ POST: 1, GET: 2, PATCH: 2 });
        fakeFetch(() => answer(500));
        expect(await failure(requests('GOOGLE')('POST', GOOGLE_EVENTS, {}))).toEqual(new ProviderHttpError(500));
        expect(calls).toHaveLength(1);
        // A throttle says nothing was made: sent again.
        fakeFetch(() => (calls.length === 1 ? answer(429) : answer(200, { id: 'e' })));
        expect(await requests('GOOGLE')('POST', GOOGLE_EVENTS, {})).toMatchObject({ status: 200 });
    });

    it("sends nothing anywhere but the provider's own fixed origin", async () => {
        const elsewhere = ['https://evil.example/x', 'http://www.googleapis.com/x', 'https://www.googleapis.com.evil.example/', 'https://user:pw@www.googleapis.com/', 'https://www.googleapis.com:8443/', 'https://graph.microsoft.com/v1.0/me', 'nonsense'];
        expect(elsewhere.filter((url) => providerUrlAllowed('GOOGLE', url))).toEqual([]);
        for (const url of elsewhere) await expect(requests('GOOGLE')('GET', url)).rejects.toThrow(/fixed origin/);
        expect(calls).toHaveLength(0);
        expect(providerUrlAllowed('GOOGLE', GOOGLE_EVENTS)).toBe(true);
    });
});

describe('what an event carries', () => {
    const e = { kind: 'WORK_ITEM' as const, sourceId: 'w1', title: 'Fix login', dueDate: '2026-12-10', link: 'https://isl.test/t/acme/pm/work-items/ISL-12' };

    it('Google: the title, one link as the whole description, an all-day private free event, the client id; nothing else', () => {
        expect(googleEventBody('a'.repeat(40), e)).toEqual({
            summary: 'Fix login',
            description: e.link,
            start: { date: '2026-12-10' },
            end: { date: '2026-12-11' },
            transparency: 'transparent',
            visibility: 'private',
            extendedProperties: { private: { islestone: 'a'.repeat(40) } },
        });
    });

    it('Graph: the subject, the link as plain text, all-day private free; nothing else', () => {
        expect(graphEventBody(e)).toEqual({
            subject: 'Fix login',
            body: { contentType: 'text', content: e.link },
            start: { dateTime: '2026-12-10T00:00:00', timeZone: 'UTC' },
            end: { dateTime: '2026-12-11T00:00:00', timeZone: 'UTC' },
            isAllDay: true,
            sensitivity: 'private',
            showAs: 'free',
        });
    });
});

describe('PM_CALENDAR_SYNC', () => {
    it('is open only at 1', () => {
        const before = process.env.PM_CALENDAR_SYNC;
        const open = [undefined, '', '0', 'true', '1'].map((v) => {
            if (v === undefined) delete process.env.PM_CALENDAR_SYNC;
            else process.env.PM_CALENDAR_SYNC = v;
            return isPmCalendarSyncOpen();
        });
        if (before === undefined) delete process.env.PM_CALENDAR_SYNC;
        else process.env.PM_CALENDAR_SYNC = before;
        expect(open).toEqual([false, false, false, false, true]);
    });

    it('a production process refuses it without one complete sign-in app, and nothing else', () => {
        const production = { NODE_ENV: 'production', PM_CALENDAR_SYNC: '1' };
        const answers = [
            production,
            { ...production, GOOGLE_CLIENT_ID: 'x' },
            { ...production, GOOGLE_CLIENT_ID: 'your-google-client-id', GOOGLE_CLIENT_SECRET: 'x' },
            { ...production, MICROSOFT_CLIENT_ID: 'x', MICROSOFT_CLIENT_SECRET: 'y' }, // pragma: allowlist secret
            { NODE_ENV: 'production' },
            { NODE_ENV: 'development', PM_CALENDAR_SYNC: '1' },
        ].map((env) => checkProductionPmCalendarSync(env).ok);
        expect(answers).toEqual([false, false, false, true, true, true]);
    });
});

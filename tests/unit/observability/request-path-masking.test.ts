/**
 * A recorded request path never holds a link credential.
 *
 * Some public routes take their credential as a path segment. One value in
 * `withApiErrorHandling` feeds the request log context, the failure message,
 * the span, the metrics and Sentry, so each of those is read here for every
 * such route. The routes are DERIVED from disk: a new `[token]` route whose
 * parent is not registered in `vital-route.ts` fails.
 */
const metricAttributes: Array<Record<string, unknown>> = [];
jest.mock('@opentelemetry/api', () => {
    const actual = jest.requireActual('@opentelemetry/api');
    const record = (_value: number, attributes: Record<string, unknown>) => {
        metricAttributes.push(attributes);
    };
    return {
        ...actual,
        metrics: {
            ...actual.metrics,
            getMeter: () => ({
                createCounter: () => ({ add: record }),
                createHistogram: () => ({ record }),
                createObservableGauge: () => ({ addCallback: () => undefined }),
                createUpDownCounter: () => ({ add: record }),
            }),
        },
    };
});

const sentryCalls: unknown[] = [];
jest.mock('@sentry/nextjs', () => ({
    withScope: (cb: (scope: unknown) => void) => {
        const keep = (...args: unknown[]) => { sentryCalls.push(args); };
        cb({ setTag: keep, setContext: keep, setUser: keep });
    },
    captureException: () => 'event-id',
}));

const packRead = jest.fn();
jest.mock('@/app-layer/usecases/audit-readiness', () => ({
    getPackByShareToken: (...args: unknown[]) => packRead(...args),
    addShareComment: (...args: unknown[]) => packRead(...args),
}));

import * as path from 'node:path';
import { trace } from '@opentelemetry/api';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from '@opentelemetry/sdk-trace';
import { NextRequest, NextResponse } from 'next/server';

import { GET, POST } from '@/app/api/audit/shared/[token]/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { internal, notFound } from '@/lib/errors/types';
import { getRequestContext } from '@/lib/observability/context';
import { pinoInstance } from '@/lib/observability/logger';
import { normalizeRoute } from '@/lib/observability/metrics';
import { urlRedactingSpanProcessor } from '@/lib/observability/url-redacting-span-processor';
import { maskCapabilitySegments, normalizeVitalRoute } from '@/lib/observability/vital-route';
import { API_READ_LIMIT, clearAllRateLimits } from '@/lib/security/rate-limit';
import { repoRelativeFiles } from '../../helpers/repo-files';

/** The shapes links use, and one with no digit, which only a registered parent catches. */
const SECRETS = {
    hex: '9f3a2b1c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8',
    hexStartingWithC: 'cf3a2b1c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8',
    base64url: 'Ab3-x9_Qz1LmNoPqRsTuVwXyZ0123456789abcdEFG',
    longFirstRun: 'AbcdefghijKLMNOPqrstuvwx-yz_AbcdefghKLMNOPq',
    // Made up, in the shape of a customer link's token. No workspace ever issued it.
    prefixed: 'cql_Ab3-x9_Qz1LmNoPqRsTuVwXyZ0123456789abcdEFG', // pragma: allowlist secret
} as const;

/** Every URL on disk that carries a `[token]` segment, as `/a/b/[token]/c`. */
const TOKEN_ROUTES: readonly string[] = [
    ...new Set(
        repoRelativeFiles()
            .filter((f) => f.startsWith('src/app/') && /\/(?:route|page)\.tsx?$/.test(f))
            .map((f) => path.posix.dirname(f).slice('src/app'.length))
            .map((d) => d.split('/').filter((seg) => !/^\(.*\)$/.test(seg)).join('/'))
            .filter((d) => d.split('/').includes('[token]')),
    ),
].sort();
const API_TOKEN_ROUTES = TOKEN_ROUTES.filter((r) => r.startsWith('/api/'));

const CASES = API_TOKEN_ROUTES.flatMap((route) =>
    Object.entries(SECRETS).map(([shape, secret]) => [route, shape, secret] as const),
);

const exporter = new InMemorySpanExporter();
const logged: unknown[] = [];

beforeAll(() => {
    trace.setGlobalTracerProvider(
        new TracerProvider({
            spanProcessors: [urlRedactingSpanProcessor(), new SimpleSpanProcessor({ exporter })],
        }),
    );
});

beforeEach(() => {
    exporter.reset();
    logged.length = 0;
    metricAttributes.length = 0;
    sentryCalls.length = 0;
    for (const level of ['debug', 'info', 'warn', 'error', 'fatal'] as const) {
        jest.spyOn(pinoInstance, level).mockImplementation(((...args: unknown[]) => {
            logged.push(args);
        }) as never);
    }
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => trace.disable());

const spanAttributes = () => exporter.getFinishedSpans().map((s) => s.attributes);

describe('the routes that carry a credential in their path', () => {
    it('reads a real population', () => {
        expect(TOKEN_ROUTES).toEqual(expect.arrayContaining([
            '/api/audit/shared/[token]',
            '/api/crm-booking/[token]',
            '/api/crm-quote-document/[token]',
            '/api/invites/[token]',
            '/api/invites/[token]/start-signin',
            '/api/org/invite/[token]',
            '/api/org/invite/[token]/start-signin',
            '/api/trust/download/[token]',
            '/audit/shared/[token]',
            '/invite/[token]',
        ]));
    });

    it.each(TOKEN_ROUTES)('%s is masked whatever the value looks like', (route) => {
        // `x` has none of the shape the general rule looks for, so only a
        // registered parent masks it.
        for (const secret of [...Object.values(SECRETS), 'x']) {
            const pathname = route.replace('[token]', secret);
            expect(maskCapabilitySegments(pathname)).toBe(route);
            expect(normalizeVitalRoute(pathname)).toBe(route);
            expect(normalizeRoute(pathname)).toBe(route);
        }
    });
});

describe('what a request to one of them records', () => {
    it.each(CASES)('%s, answered (%s)', async (route, _shape, secret) => {
        let contextRoute: string | undefined;
        const res = await withApiErrorHandling(async () => {
            contextRoute = getRequestContext()?.route;
            return NextResponse.json({ ok: true });
        })(new NextRequest(`http://localhost${route.replace('[token]', secret)}`), {});

        expect(res.status).toBe(200);
        expect(contextRoute).toBe(route);
        expect(logged.length).toBeGreaterThan(0);
        expect(spanAttributes()).toContainEqual(expect.objectContaining({ 'http.route': route }));
        expect(metricAttributes).toContainEqual(expect.objectContaining({ 'http.route': route }));
        expect(JSON.stringify([logged, spanAttributes(), metricAttributes])).not.toContain(secret);
    });

    it.each(CASES)('%s, failing (%s)', async (route, _shape, secret) => {
        const request = () => new NextRequest(`http://localhost${route.replace('[token]', secret)}`);
        await withApiErrorHandling(async () => { throw notFound('no such link'); })(request(), {});
        await withApiErrorHandling(async () => { throw internal('the server failed'); })(request(), {});

        expect(logged.map((args) => (args as unknown[])[1])).toEqual(expect.arrayContaining([
            `request failed 404 GET ${route}`,
            `request failed 500 GET ${route}`,
        ]));
        expect(sentryCalls).toContainEqual(['route', route]);
        expect(JSON.stringify([logged, spanAttributes(), metricAttributes, sentryCalls]))
            .not.toContain(secret);
    });
});

describe('a refused read of a shared pack', () => {
    const saved = process.env.RATE_LIMIT_ENABLED;
    beforeEach(() => {
        process.env.RATE_LIMIT_ENABLED = '1';
        clearAllRateLimits();
        packRead.mockResolvedValue({ ok: true });
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.RATE_LIMIT_ENABLED;
        else process.env.RATE_LIMIT_ENABLED = saved;
        clearAllRateLimits();
    });

    const call = (handler: typeof GET, method: 'GET' | 'POST', token: string) =>
        handler(
            new NextRequest(`http://localhost/api/audit/shared/${token}`, {
                method,
                headers: { 'x-forwarded-for': method === 'GET' ? '192.0.2.1' : '192.0.2.2' },
                ...(method === 'POST' && { body: JSON.stringify({ kind: 'COMMENT', body: 'hello' }) }),
            }),
            { params: Promise.resolve({ token }) },
        );

    it('names no token in the log or the answer, and still counts each share apart', async () => {
        for (let i = 0; i < API_READ_LIMIT.maxAttempts; i++) {
            expect((await call(GET, 'GET', SECRETS.hex)).status).toBe(200);
        }
        const refused = await call(GET, 'GET', SECRETS.hex);
        expect(refused.status).toBe(429);
        const body = await refused.text();
        expect(body).toContain('audit-share-read:');
        expect(body).not.toContain(SECRETS.hex);
        expect(logged.map((args) => (args as unknown[])[1])).toContain('rate-limit.blocked');
        expect(JSON.stringify(logged)).not.toContain(SECRETS.hex);

        // Another share from the same address keeps its own budget.
        expect((await call(GET, 'GET', SECRETS.hexStartingWithC)).status).toBe(200);
    });

    it('a refused message names none either', async () => {
        let status = 201;
        let body = '';
        for (let i = 0; status === 201 && i < 1_000; i++) {
            const res = await call(POST, 'POST', SECRETS.base64url);
            status = res.status;
            body = await res.text();
        }
        expect(status).toBe(429);
        expect(body).not.toContain(SECRETS.base64url);
        expect(JSON.stringify(logged)).not.toContain(SECRETS.base64url);
    });
});

describe('a span somebody else opened', () => {
    it('has the credential taken out of its URL', () => {
        const url = `/api/audit/shared/${SECRETS.hex}?t=${SECRETS.base64url}&page=2`;
        trace.getTracer('next.js')
            .startSpan('GET', { attributes: { 'http.target': url, 'http.url': `https://app.example.com${url}` } })
            .end();

        const [attributes] = spanAttributes();
        expect(attributes['http.target']).toBe('/api/audit/shared/[token]?t=%5BRedacted%5D&page=2');
        expect(attributes['http.url'])
            .toBe('https://app.example.com/api/audit/shared/[token]?t=%5BRedacted%5D&page=2');
    });
});

describe('what the mask keeps', () => {
    it.each([
        '/api/t/acme/controls/ckxyz01234567890123456789',
        '/api/t/acme/x/3f2504e0-4f89-11d3-9a0c-0305e82c3301',
        '/api/t/a-workspace-with-a-long-name-2/risks/42',
        '/invite/result',
        '/invite/org',
        '/api/livez',
        '/',
    ])('%s is recorded as it is', (pathname) => {
        expect(maskCapabilitySegments(pathname)).toBe(pathname);
    });

    it('a masked path is a fixed point', () => {
        const once = maskCapabilitySegments(`/api/org/invite/${SECRETS.hex}/start-signin`);
        expect(maskCapabilitySegments(once)).toBe(once);
        expect(normalizeRoute(once)).toBe(once);
    });

    it('masks a credential on a path nobody registered', () => {
        expect(maskCapabilitySegments(`/api/some-future-link/${SECRETS.hex}`))
            .toBe('/api/some-future-link/[token]');
        expect(maskCapabilitySegments(`/api/some-future-link/${SECRETS.hexStartingWithC}`))
            .toBe('/api/some-future-link/[token]');
    });
});

/**
 * The secret in a public link is never written to a log line, a span, a
 * metric label, an error report or a policy-violation report.
 *
 * Each sink runs for real up to its edge: the API wrapper with the real
 * logger, a real OpenTelemetry tracer and the real metric recorder; Sentry
 * through the hooks `initSentry` installs; the CSP report through its parser
 * and store. The paths are derived from the routes on disk that the edge lets
 * through without a session, so a new public link is covered when it is added.
 */
const sentryInit: { current: Record<string, unknown> | null } = { current: null };
const sentryScope: unknown[] = [];

jest.mock('@sentry/nextjs', () => ({
    init: (cfg: Record<string, unknown>) => { sentryInit.current = cfg; },
    getClient: () => ({}),
    withScope: (cb: (scope: unknown) => void) => cb({
        setTag: (...args: unknown[]) => sentryScope.push(args),
        setContext: (...args: unknown[]) => sentryScope.push(args),
        setUser: (...args: unknown[]) => sentryScope.push(args),
    }),
    captureException: () => 'event-id',
}));

import * as path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { metrics, trace, type MeterProvider } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { repoRelativeFiles } from '../../helpers/repo-files';
import { isPublicPath } from '@/lib/auth/guard';
import { withApiErrorHandling } from '@/lib/errors/api';
import { pinoInstance } from '@/lib/observability/logger';
import { initSentry, _resetForTesting } from '@/lib/observability/sentry';
import { capabilityRoute } from '@/lib/observability/capability-route';
import { LinkSecretSpanProcessor } from '@/lib/observability/link-secret-span-processor';
import { getViolationSummary, parseLegacyReport, storeViolation, _resetForTesting as resetCsp } from '@/lib/security/csp-violations';

const metricLabels: unknown[] = [];
const recordingMeters = {
    getMeter: () => ({
        createCounter: () => ({ add: (_n: number, labels: unknown) => metricLabels.push(labels) }),
        createHistogram: () => ({ record: (_n: number, labels: unknown) => metricLabels.push(labels) }),
    }),
} as unknown as MeterProvider;

/** Carries `-` and `_`, so no id or opaque-segment pattern recognises it whole. */
const SECRET = 'Ab3-x9_Qz1LmNoPqRsTuVwXyZ-0123456789_bcdEFG'; // pragma: allowlist secret -- made-up link token

/**
 * Dynamic segments of a public route that are names or record ids. Each says
 * why reading it opens nothing; every other one is treated as a secret.
 */
const NOT_A_SECRET: ReadonlyArray<{ under: RegExp; param: string; why: string }> = [
    { under: /^\/api\/a2a\//, param: '[tenantSlug]', why: 'workspace slug; the caller signs its request' },
    { under: /^\/api\/a2a\//, param: '[peerId]', why: 'record id; the peer presents its own credential' },
    { under: /^\/api\/a2a\//, param: '[...path]', why: 'method name and task id behind a bearer credential' },
    { under: /^\/api\/agent365\//, param: '[tenantSlug]', why: 'workspace slug; the connector presents a signed token' },
    { under: /^\/api\/admin\//, param: '[slug]', why: 'workspace or organization slug behind the platform key' },
    { under: /^\/api\/auth\//, param: '[...nextauth]', why: 'NextAuth action and provider names' },
    { under: /^\/api\/integrations\/webhooks\//, param: '[provider]', why: 'provider name; the body is signed' },
    { under: /^\/api\/scim\//, param: '[id]', why: 'directory record id behind a bearer token' },
    { under: /^\/api\/t\//, param: '[tenantSlug]', why: 'workspace slug; the device presents its token in a header' },
    { under: /^\/(?:api\/)?trust\//, param: '[slug]', why: 'the published name of a public page' },
    { under: /^\/(?:api\/)?vendor-assessment\//, param: '[assessmentId]', why: 'record id; the secret is the ?t= parameter' },
];

/** Every page and route the edge serves without a session, with its dynamic segments. */
const PUBLIC_ROUTES: readonly string[] = repoRelativeFiles().flatMap((file) => {
    const match = /^src\/app\/(.*)\/(?:page\.tsx|route\.ts)$/.exec(file);
    if (!match) return [];
    const segments = path.posix.normalize(match[1]).split('/').filter((s) => !/^\(.*\)$/.test(s));
    if (!segments.some((s) => s.startsWith('['))) return [];
    const template = `/${segments.join('/')}`;
    const sample = template.replace(/\[[^\]]+\]/g, 'sample');
    return isPublicPath(sample) ? [template] : [];
}).sort();

const isSecret = (template: string, param: string) =>
    !NOT_A_SECRET.some((entry) => entry.under.test(template) && entry.param === param);

/** The public link routes whose path holds a secret, each as a live-looking path. */
const SECRET_PATHS = PUBLIC_ROUTES
    .filter((t) => (t.match(/\[[^\]]+\]/g) ?? []).some((p) => isSecret(t, p)))
    .map((t) => t.replace(/\[[^\]]+\]/g, (p) => (isSecret(t, p) ? SECRET : 'sample')));

describe('the population', () => {
    it('finds the public link routes, and every exemption is used', () => {
        expect(SECRET_PATHS).toEqual(expect.arrayContaining([
            `/audit/shared/${SECRET}`,
            `/api/audit/shared/${SECRET}`,
            `/crm-booking/${SECRET}`,
            `/api/crm-booking/${SECRET}`,
            `/api/crm-quote-document/${SECRET}`,
            `/api/trust/download/${SECRET}`,
            `/api/invites/${SECRET}/start-signin`,
            `/invite/org/${SECRET}`,
        ]));
        const unused = NOT_A_SECRET.filter(
            (entry) => !PUBLIC_ROUTES.some((t) => entry.under.test(t) && t.includes(entry.param)),
        );
        expect(unused).toEqual([]);
    });
});

describe.each(SECRET_PATHS)('%s', (pathname) => {
    it('is recorded as its template', () => {
        const label = capabilityRoute(pathname);
        expect(label).not.toContain(SECRET);
        expect(label).toBe(pathname.replace(SECRET, '[token]'));
    });
});

const API_PATHS = SECRET_PATHS.filter((p) => p.startsWith('/api/'));

describe('the API wrapper', () => {
    const exporter = new InMemorySpanExporter();
    const lines: unknown[] = [];

    beforeAll(() => {
        trace.setGlobalTracerProvider(
            new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
        );
        metrics.setGlobalMeterProvider(recordingMeters);
    });
    afterAll(() => {
        trace.disable();
        metrics.disable();
    });

    beforeEach(() => {
        exporter.reset();
        lines.length = 0;
        metricLabels.length = 0;
        sentryScope.length = 0;
        for (const level of ['info', 'warn', 'error'] as const) {
            jest.spyOn(pinoInstance, level).mockImplementation(((...args: unknown[]) => {
                lines.push(args);
            }) as never);
        }
    });
    afterEach(() => jest.restoreAllMocks());

    it.each(API_PATHS)('records %s without the secret, served or failed', async (pathname) => {
        const url = `https://app.test${pathname}`;
        await withApiErrorHandling(async () => NextResponse.json({ ok: true }))(new NextRequest(url), {});
        await withApiErrorHandling(async () => { throw new Error('boom'); })(new NextRequest(url), {});

        const spans = exporter.getFinishedSpans().map((s) => ({ name: s.name, attributes: s.attributes }));
        // Each sink was reached; an absent record would prove nothing.
        expect(lines.length).toBeGreaterThanOrEqual(4);
        expect(spans).toHaveLength(2);
        expect(metricLabels.length).toBeGreaterThanOrEqual(5);
        expect(sentryScope.length).toBeGreaterThan(0);

        expect(JSON.stringify({ lines, spans, metricLabels, sentryScope })).not.toContain(SECRET);
        expect(spans[0].attributes['http.route']).toBe(pathname.replace(SECRET, '[token]'));
    });

    it('still records a workspace route as it was requested', async () => {
        await withApiErrorHandling(async () => NextResponse.json({ ok: true }))(
            new NextRequest('https://app.test/api/t/acme/controls/ckxyz01234567890123456789'),
            {},
        );
        expect(exporter.getFinishedSpans()[0].attributes['http.route'])
            .toBe('/api/t/acme/controls/ckxyz01234567890123456789');
    });
});

describe('the spans the framework makes', () => {
    it('are exported without a link secret, a query string or a changed route', () => {
        const exporter = new InMemorySpanExporter();
        const tracer = new TracerProvider({
            spanProcessors: [new LinkSecretSpanProcessor(), new SimpleSpanProcessor({ exporter })],
        }).getTracer('next.js');

        for (const pathname of SECRET_PATHS) {
            tracer.startSpan('GET', { attributes: { 'http.method': 'GET', 'http.target': pathname } }).end();
        }
        tracer.startSpan('GET', { attributes: { 'http.target': `/vendor-assessment/a1?t=${SECRET}` } }).end();
        tracer.startSpan(`fetch GET https://app.test/api/crm-booking/${SECRET}?x=${SECRET}`, {
            attributes: { 'http.url': `https://app.test/api/crm-booking/${SECRET}?x=${SECRET}` },
        }).end();
        tracer.startSpan('GET /t/[tenantSlug]/controls', {
            attributes: { 'http.target': '/t/acme/controls', 'http.route': '/t/[tenantSlug]/controls' },
        }).end();

        const spans = exporter.getFinishedSpans();
        expect(spans).toHaveLength(SECRET_PATHS.length + 3);
        expect(JSON.stringify(spans.map((s) => [s.name, s.attributes]))).not.toContain(SECRET);

        const [query, outgoing, page] = spans.slice(-3);
        expect(query.attributes['http.target']).toBe('/vendor-assessment/a1');
        expect(outgoing.name).toBe('fetch GET https://app.test/api/crm-booking/[token]');
        expect(outgoing.attributes['http.url']).toBe('https://app.test/api/crm-booking/[token]');
        expect(page.name).toBe('GET /t/[tenantSlug]/controls');
        expect(page.attributes['http.target']).toBe('/t/acme/controls');
    });
});

describe('an error report', () => {
    type Hook = (event: Record<string, unknown>, hint: Record<string, unknown>) => unknown;
    const saved = process.env.SENTRY_DSN;

    beforeEach(() => {
        sentryInit.current = null;
        _resetForTesting();
        process.env.SENTRY_DSN = 'https://key@sentry.test/1';
        initSentry();
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.SENTRY_DSN;
        else process.env.SENTRY_DSN = saved;
    });

    const LINKS = [...SECRET_PATHS, `/vendor-assessment/a1?t=${SECRET}`];

    it('leaves without the secret', () => {
        const beforeSend = sentryInit.current?.beforeSend as Hook;
        for (const pathname of LINKS) {
            const url = `https://app.test${pathname}`;
            const sent = beforeSend({
                transaction: `GET ${pathname}`,
                request: { url },
                breadcrumbs: [
                    { category: 'fetch', data: { url } },
                    { category: 'navigation', data: { from: '/', to: pathname } },
                    { category: 'navigation', data: { from: '/', to: `/login?next=${encodeURIComponent(pathname)}` } },
                ],
                contexts: { trace: { trace_id: 'a', span_id: 'b', data: { 'http.target': pathname, 'url.full': url } } },
            }, {});
            expect(sent).not.toBeNull();
            expect(JSON.stringify(sent)).not.toContain(SECRET);
        }
    });

    it('sends its spans without the secret', () => {
        const beforeSendSpan = sentryInit.current?.beforeSendSpan as Hook;
        for (const pathname of LINKS) {
            const url = `https://app.test${pathname}`;
            const sent = beforeSendSpan({
                name: `GET ${url}`,
                attributes: { 'http.url': url, 'http.target': pathname, 'url.query': `?t=${SECRET}`, 'http.status_code': 200 },
            }, {});
            expect(JSON.stringify(sent)).not.toContain(SECRET);
            expect(sent).toMatchObject({ attributes: { 'http.status_code': 200 } });
        }
    });
});

describe('a content-security-policy report', () => {
    beforeEach(() => resetCsp());

    it('is kept and logged without the secret of the page that sent it', () => {
        const lines: unknown[] = [];
        const warn = jest.spyOn(pinoInstance, 'warn').mockImplementation(((...args: unknown[]) => {
            lines.push(args);
        }) as never);
        for (const pathname of [...SECRET_PATHS, `/vendor-assessment/a1?t=${SECRET}`]) {
            const violation = parseLegacyReport({
                'csp-report': {
                    'document-uri': `https://app.test${pathname}`,
                    'violated-directive': 'script-src',
                    'blocked-uri': 'inline',
                    'source-file': `https://app.test${pathname}`,
                },
            }, '203.0.113.1', 'browser');
            storeViolation(violation!);
        }
        warn.mockRestore();
        expect(lines).toHaveLength(SECRET_PATHS.length + 1);
        expect(JSON.stringify([lines, getViolationSummary()])).not.toContain(SECRET);
    });
});

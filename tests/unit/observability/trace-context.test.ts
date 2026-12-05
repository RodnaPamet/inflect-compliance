/**
 * W3C trace context across MCP and A2A (#6118), and the sampler rule that a
 * remote caller never switches our sampling off (#6129).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
    ROOT_CONTEXT,
    SpanKind,
    TraceFlags,
    context as otelContext,
    trace,
    type SpanContext,
} from '@opentelemetry/api';
import { InMemorySpanExporter, SamplingDecision, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

const safeFetchMock = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (...a: unknown[]) => safeFetchMock(...a),
}));

import { linkFromMeta, linkFromTraceparent, traceContextHeaders } from '@/lib/observability/trace-context';
import { remoteCannotDisableSampling } from '@/lib/observability/sampler';
import { wirePost } from '@/lib/mcp/wire-transport';

const TRACE = '0af7651916cd43dd8448eb211c80319c';
const SPAN = 'b7ad6b7169203331';
const VALID = `00-${TRACE}-${SPAN}-01`;

const contextManager = new AsyncLocalStorageContextManager();
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
    otelContext.setGlobalContextManager(contextManager.enable());
});
afterAll(() => {
    contextManager.disable();
    otelContext.disable();
});

describe('reading a traceparent a caller sent', () => {
    it('links to a valid one', () => {
        expect(linkFromTraceparent(VALID)?.context).toEqual(
            expect.objectContaining({ traceId: TRACE, spanId: SPAN, isRemote: true }),
        );
    });

    it.each([
        ['not a string', 42],
        ['malformed', 'not-a-traceparent'],
        ['an all-zero trace id', `00-${'0'.repeat(32)}-${SPAN}-01`],
        ['an all-zero span id', `00-${TRACE}-${'0'.repeat(16)}-01`],
        ['over-long', `${VALID}-and-then-some-more-text`],
    ])('ignores one that is %s', (_label, value) => {
        expect(linkFromTraceparent(value)).toBeNull();
    });

    it('reads it from an MCP message’s params._meta', () => {
        expect(linkFromMeta({ name: 'list_risks', _meta: { traceparent: VALID } })?.context.traceId).toBe(TRACE);
        expect(linkFromMeta({ name: 'list_risks' })).toBeNull();
        expect(linkFromMeta(undefined)).toBeNull();
    });
});

describe('naming the sending span on an outbound request', () => {
    it('sends nothing when no span is active', () => {
        expect(traceContextHeaders()).toEqual({});
    });

    it('sends traceparent for the active span, and no baggage', () => {
        const span = provider.getTracer('t').startSpan('send');
        const headers = otelContext.with(trace.setSpan(ROOT_CONTEXT, span), () => traceContextHeaders());
        span.end();
        const { traceId, spanId } = span.spanContext();
        expect(headers).toEqual({ traceparent: `00-${traceId}-${spanId}-01` });
    });

    it('wirePost carries it on every MCP and A2A request, and a caller’s own header wins', async () => {
        const seen: Record<string, string>[] = [];
        const fetchImpl = jest.fn(async (_url: string, init: RequestInit) => {
            seen.push(init.headers as Record<string, string>);
            return new Response('{}', { status: 200 });
        });
        const span = provider.getTracer('t').startSpan('send');
        await otelContext.with(trace.setSpan(ROOT_CONTEXT, span), async () => {
            await wirePost({ url: 'https://mcp.example.com/rpc', headers: {}, body: '{}', timeoutMs: 1_000, fetchImpl });
            await wirePost({ url: 'https://mcp.example.com/rpc', headers: { traceparent: VALID }, body: '{}', timeoutMs: 1_000, fetchImpl });
        });
        span.end();
        expect(seen[0].traceparent).toBe(`00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`);
        expect(seen[1].traceparent).toBe(VALID);
    });
});

describe('the sampler (#6129)', () => {
    const sampler = remoteCannotDisableSampling();
    const remoteParent = (flags: TraceFlags): SpanContext => ({
        traceId: TRACE,
        spanId: SPAN,
        traceFlags: flags,
        isRemote: true,
    });
    const decide = (parent: SpanContext) =>
        sampler.shouldSample(trace.setSpanContext(ROOT_CONTEXT, parent), TRACE, 'GET /api/mcp', SpanKind.SERVER, {}, []).decision;

    it('samples a request whose caller said "not sampled"', () => {
        expect(decide(remoteParent(TraceFlags.NONE))).toBe(SamplingDecision.RECORD_AND_SAMPLED);
    });

    it('samples one whose caller said "sampled", and a root', () => {
        expect(decide(remoteParent(TraceFlags.SAMPLED))).toBe(SamplingDecision.RECORD_AND_SAMPLED);
        expect(sampler.shouldSample(ROOT_CONTEXT, TRACE, 'root', SpanKind.SERVER, {}, []).decision).toBe(
            SamplingDecision.RECORD_AND_SAMPLED,
        );
    });

    it('is the sampler the tracer provider is built with', () => {
        const src = fs.readFileSync(path.join(__dirname, '../../../src/lib/observability/instrumentation.ts'), 'utf8');
        expect(src).toMatch(/sampler:\s*remoteCannotDisableSampling\(\)/);
    });
});

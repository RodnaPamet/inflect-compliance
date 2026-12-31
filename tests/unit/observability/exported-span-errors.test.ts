/**
 * What an exporter is given of a failure, whoever recorded it. Next.js opens spans of
 * its own and writes the error's message and stack on them, so the bootstrap runs here
 * as it does in production, Next's own tracer records the failure, and only the two
 * exporters that would call a collector are replaced.
 */
import { SpanStatusCode, trace, type Exception } from '@opentelemetry/api';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AppRenderSpan } from 'next/dist/server/lib/trace/constants';
import { getTracer } from 'next/dist/server/lib/trace/tracer';

import { badRequest } from '@/lib/errors/types';
import { initTelemetry, shutdownTelemetry } from '@/lib/observability/instrumentation';
import { traceOperation } from '@/lib/observability/tracing';

const mockExporters: InMemorySpanExporter[] = [];
jest.mock('@opentelemetry/exporter-trace-otlp-http', () => {
    const { InMemorySpanExporter: Kept } = jest.requireActual<typeof import('@opentelemetry/sdk-trace')>('@opentelemetry/sdk-trace');
    return {
        OTLPTraceExporter: class extends Kept {
            constructor() {
                super();
                mockExporters.push(this);
            }
            // What was exported is read after the shutdown.
            override shutdown = () => Promise.resolve();
        },
    };
});
jest.mock('@opentelemetry/exporter-metrics-otlp-http', () => ({
    OTLPMetricExporter: class {
        export = (_metrics: unknown, done: (result: { code: number }) => void) => done({ code: 0 });
        forceFlush = () => Promise.resolve();
        shutdown = () => Promise.resolve();
    },
}));

/** Its second line has the form of a frame. */
const PLANTED = 'Ivanova owes 4,200\n    at the end of the month (note:1:2)';
const { OTEL_ENABLED } = process.env;

beforeEach(async () => {
    process.env.OTEL_ENABLED = 'true';
    trace.disable();
    await initTelemetry();
});
afterAll(() => {
    if (OTEL_ENABLED === undefined) delete process.env.OTEL_ENABLED;
    else process.env.OTEL_ENABLED = OTEL_ENABLED;
});

/** The one span that was exported, and all that it says. */
async function exported() {
    await shutdownTelemetry(10_000);
    const spans = mockExporters.at(-1)?.getFinishedSpans() ?? [];
    expect(spans).toHaveLength(1);
    const [{ name, status, attributes, events, ended }] = spans;
    expect(ended).toBe(true);
    return { name, status, events: events.map((event) => event.attributes), all: JSON.stringify({ name, status, attributes, events }) };
}

/** A page of Next's that fails to render with `error`. */
const renders = (error: Error) =>
    getTracer().trace(AppRenderSpan.getBodyResult, { spanName: 'render route (app) /t/[tenantSlug]/risks' }, async () => {
        throw error;
    });

/** A span of any other library. */
function records(status: string | undefined, exception?: Exception) {
    const span = trace.getTracer('another library').startSpan('call');
    if (exception !== undefined) span.recordException(exception);
    span.setStatus({ code: SpanStatusCode.ERROR, message: status });
    span.end();
}

describe('what leaves the process of a failure', () => {
    it('that Next.js recorded is its class and its place, and not its message', async () => {
        await expect(renders(new RangeError(PLANTED))).rejects.toThrow('Ivanova');
        const { all, name, status, events } = await exported();
        expect(name).toBe('render route (app) /t/[tenantSlug]/risks');
        expect(status).toEqual({ code: SpanStatusCode.ERROR, message: 'RangeError' });
        expect(events).toEqual([
            {
                'exception.type': 'RangeError',
                'exception.stacktrace': expect.stringMatching(/^RangeError\n\s+at .*exported-span-errors\.test\.ts/),
            },
        ]);
        expect(all).not.toMatch(/Ivanova|end of the month/);
    });

    it('keeps the code of an error that has one, and its class beside it', async () => {
        const refused = Object.assign(new TypeError(PLANTED), { code: 'P2002' });
        await expect(renders(refused)).rejects.toThrow('Ivanova');
        const { all, status, events } = await exported();
        expect(status.message).toBe('P2002');
        expect(events).toEqual([{ 'exception.type': 'P2002', 'exception.stacktrace': expect.stringMatching(/^TypeError\n\s+at /) }]);
        expect(all).not.toMatch(/Ivanova|end of the month/);
    });

    it('is as it was where this product recorded it', async () => {
        await expect(
            traceOperation('report.make', {}, async () => {
                throw badRequest(PLANTED);
            }),
        ).rejects.toThrow('Ivanova');
        const { status, events } = await exported();
        expect(status.message).toBe('BAD_REQUEST');
        expect(events[0]?.['exception.stacktrace']).toMatch(/^ValidationError\n\s+at badRequest .*\n\s+at .*exported-span-errors\.test\.ts/);
    });

    it.each<[string, string | undefined, Exception | undefined, string | undefined]>([
        ['a sentence for a status, and nothing else', 'Ivanova owes', undefined, undefined],
        ['one word for a status, which the exception repeats', 'IVANOVA', { name: 'TypeError', message: 'IVANOVA' }, 'TypeError'],
        ['a text instead of an error', undefined, 'Ivanova owes', undefined],
        ['a stack that begins with a text', 'Refusal', { name: 'Refusal', message: '', stack: 'Ivanova: owes\n    at f (a.ts:1:2)' }, 'Refusal'],
    ])('holds nothing of %s', async (_what, said, exception, kept) => {
        records(said, exception);
        const { status, all } = await exported();
        expect(status).toEqual({ code: SpanStatusCode.ERROR, message: kept });
        expect(all).not.toMatch(/ivanova/i);
    });
});

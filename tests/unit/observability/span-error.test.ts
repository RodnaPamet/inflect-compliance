/**
 * What a failure leaves in a trace (#6816): the error's class, its code and where it
 * was thrown. Its message can hold what a person or a record said, so it is planted
 * here and looked for in everything the span is exported with.
 */
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

import { runJobInTraceContext } from '@/lib/observability/job-trace';
import { traceRepository } from '@/lib/observability/repository-tracing';
import { recordSpanError } from '@/lib/observability/span-error';
import { traceOperation, traceUsecase } from '@/lib/observability/tracing';
import { badRequest } from '@/lib/errors/types';
import { makeRequestContext } from '../../helpers/make-context';

const PLANTED = 'Ivanova owes 4,200';
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
    trace.setGlobalTracerProvider(provider);
});
beforeEach(() => exporter.reset());
afterAll(() => provider.shutdown());

/** Everything one exported span says, as text. */
function exported() {
    const [span] = exporter.getFinishedSpans();
    const { status, attributes, events, name } = span;
    return { status, events, all: JSON.stringify({ name, status, attributes, events }) };
}

const ctx = makeRequestContext('EDITOR');
const fails = async () => {
    throw new RangeError(`${PLANTED}\n    at the end of the month`);
};

describe('a failure in a span', () => {
    it.each<[string, () => Promise<unknown>]>([
        ['a usecase', () => traceUsecase('risk.list', ctx, fails)],
        ['an operation', () => traceOperation('report.make', {}, fails)],
        ['a repository call', () => traceRepository('risk.list', ctx, fails)],
        ['a job', () => runJobInTraceContext({}, 'job.x', {}, fails)],
    ])('is told by its class and its place, and not by its message: %s', async (_what, run) => {
        await expect(run()).rejects.toThrow(PLANTED);
        const { status, events, all } = exported();
        expect(status).toEqual({ code: SpanStatusCode.ERROR, message: 'RangeError' });
        expect(events).toHaveLength(1);
        expect(events[0].attributes).toEqual({
            'exception.type': 'RangeError',
            'exception.stacktrace': expect.stringMatching(/^RangeError\n\s+at .*span-error\.test\.ts/),
        });
        expect(all).not.toContain('Ivanova');
        expect(all).not.toContain('end of the month');
    });

    it('is told by the code it carries', () => {
        const span = provider.getTracer('t').startSpan('s');
        recordSpanError(span, badRequest(PLANTED));
        span.end();
        const { status, all } = exported();
        expect(status.message).toBe('BAD_REQUEST');
        expect(all).not.toContain('Ivanova');
    });

    it('whose message was changed after it was thrown keeps neither text', () => {
        const error = new Error(`${PLANTED}, first\n    at the end of the month Ivanova`);
        error.message = 'second';
        const span = provider.getTracer('t').startSpan('s');
        recordSpanError(span, error);
        span.end();
        const { all } = exported();
        expect(all).not.toMatch(/Ivanova|second/);
        expect(all).toContain('span-error.test.ts');
    });

    it('that is no error at all is told as unknown', () => {
        const span = provider.getTracer('t').startSpan('s');
        recordSpanError(span, PLANTED);
        span.end();
        const { status, events } = exported();
        expect(status.message).toBe('unknown');
        expect(events).toEqual([]);
    });
});

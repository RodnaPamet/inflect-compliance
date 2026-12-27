/**
 * How a span says that what it wraps has failed (#6816): by the error's class, its
 * code and where it was thrown, and never by its message.
 *
 * A message can hold what a person or a record said: a validation that repeats the
 * value, a database error that quotes the key, a provider's refusal that quotes the
 * prompt. A trace leaves the process for a collector, which has none of the
 * redaction the logger has. The log line of the same failure keeps the message; the
 * request's or the job's id, which both carry, leads from one to the other.
 *
 * Next.js records the same error on spans of its own, with its message, so what
 * leaves the process goes through `withoutErrorMessages`.
 */
import { SpanStatusCode, type Span } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

import { failureCode } from '@/lib/errors/failure-code';

/** How a frame ends: a place in a file, or one of the words the engine has for none. A line of a message that begins with "at" does not. */
const FRAME = /^\s+at .*(?::\d+:\d+|<anonymous>|native|\(index \d+)\)?$/;

/** The frames of an error's stack, without the head that repeats its message. */
function framesOf(name: string, message: string, stack: string): string {
    const said = message ? stack.indexOf(message) : -1;
    const frames = (said === -1 ? stack : stack.slice(said + message.length)).split('\n').filter((line) => FRAME.test(line));
    return [name, ...frames].join('\n');
}

/** Mark `span` as failed with `error`, whatever was thrown. */
export function recordSpanError(span: Pick<Span, 'setStatus' | 'recordException'>, error: unknown): void {
    span.setStatus({ code: SpanStatusCode.ERROR, message: failureCode(error) });
    if (error instanceof Error) span.recordException({ name: error.name, stack: framesOf(error.name, error.message, error.stack ?? '') });
}

/** The form of what `failureCode` gives: "P2002", "23505", "BAD_REQUEST", "RangeError". A message is a sentence. */
const CODE = /^(?:[A-Z][A-Z0-9_]*|\d[0-9A-Z]{4}|[A-Za-z]*(?:Error|Exception)|unknown)$/;
/** The class that a stack begins with. The event of an error that has a code names only the code. */
const CLASS = /^[A-Za-z]*(?:Error|Exception)(?=[:\s]|$)/;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** `span` as it may leave: a failure in it keeps its class, its code and its frames, whoever recorded it. */
function withoutMessages(span: ReadableSpan): ReadableSpan {
    if (span.status.message === undefined && span.events.length === 0) return span;
    const messages: string[] = [];
    let type: string | undefined;
    const events = span.events.map((event) => {
        if (event.name !== 'exception') return event;
        const { 'exception.message': message, 'exception.stacktrace': stack, ...attributes } = event.attributes ?? {};
        type = text(attributes['exception.type']) || type;
        if (message !== undefined) messages.push(text(message));
        if (typeof stack === 'string') {
            attributes['exception.stacktrace'] = framesOf(CLASS.exec(stack)?.[0] ?? type ?? 'unknown', text(message), stack);
        }
        return { ...event, attributes };
    });
    const said = span.status.message;
    const status = said === undefined || (CODE.test(said) && !messages.includes(said)) ? span.status : { ...span.status, message: type };
    // The span keeps the rest itself, its methods too.
    return Object.create(span, { events: { value: events, enumerable: true }, status: { value: status, enumerable: true } }) as ReadableSpan;
}

/** `exporter`, which is given no error's message: the last place that every span passes. */
export function withoutErrorMessages(exporter: SpanExporter): SpanExporter {
    return {
        export: (spans, done) => exporter.export(spans.map(withoutMessages), done),
        forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
        shutdown: () => exporter.shutdown(),
    };
}

/**
 * How a span says that what it wraps has failed (#6816): by the error's class, its
 * code and where it was thrown, and never by its message.
 *
 * A message can hold what a person or a record said: a validation that repeats the
 * value, a database error that quotes the key, a provider's refusal that quotes the
 * prompt. A trace leaves the process for a collector, which has none of the
 * redaction the logger has. The log line of the same failure keeps the message; the
 * request's or the job's id, which both carry, leads from one to the other.
 */
import { SpanStatusCode, type Span } from '@opentelemetry/api';

import { failureCode } from '@/lib/errors/failure-code';

/** How a frame ends: a place in a file, or one of the words the engine has for none. A line of a message that begins with "at" does not. */
const FRAME = /^\s+at .*(?::\d+:\d+|<anonymous>|native|\(index \d+)\)?$/;

/** The frames of an error's stack, without the head that repeats its message. */
function framesOf(error: Error): string {
    const stack = error.stack ?? '';
    const said = error.message ? stack.indexOf(error.message) : -1;
    const frames = (said === -1 ? stack : stack.slice(said + error.message.length)).split('\n').filter((line) => FRAME.test(line));
    return [error.name, ...frames].join('\n');
}

/** Mark `span` as failed with `error`, whatever was thrown. */
export function recordSpanError(span: Pick<Span, 'setStatus' | 'recordException'>, error: unknown): void {
    span.setStatus({ code: SpanStatusCode.ERROR, message: failureCode(error) });
    if (error instanceof Error) span.recordException({ name: error.name, stack: framesOf(error) });
}

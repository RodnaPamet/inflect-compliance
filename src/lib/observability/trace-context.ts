/**
 * W3C trace context across MCP and A2A (#6118).
 *
 * Outbound, every MCP and A2A request names the span that sent it
 * (`traceContextHeaders`, called by `wirePost`), so the far end's trace can
 * join ours. Only `traceparent` and `tracestate` are sent. `baggage`, which the
 * global propagator also writes, can carry values, and a request to another
 * organisation is no place for them.
 *
 * Inbound, an incoming request's own `traceparent` HEADER is already honoured:
 * Next.js parents the request's root span on it. An MCP message may also carry
 * trace context in `params._meta` (the 2026-07-28 revision puts it there), one
 * per message in a batch. `linkFromMeta` turns that into a span LINK, never a
 * parent: the request already has its parent, and a value inside a body we
 * have not finished checking does not get to place our spans.
 *
 * Whatever a caller sends, it never decides whether we sample: see
 * `remoteCannotDisableSampling` (#6129).
 */
import { ROOT_CONTEXT, context as otelContext, trace, type Link } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const propagator = new W3CTraceContextPropagator();

/** `traceparent` (and `tracestate`) for the active span; empty with none. */
export function traceContextHeaders(): Record<string, string> {
    const carrier: Record<string, string> = {};
    propagator.inject(otelContext.active(), carrier, {
        set: (c, key, value) => {
            c[key] = value;
        },
    });
    return carrier;
}

/** A link to the span a `traceparent` names, or `null` for anything not a valid one. */
export function linkFromTraceparent(traceparent: unknown, tracestate?: unknown): Link | null {
    if (typeof traceparent !== 'string' || traceparent.length > 55) return null;
    const carrier: Record<string, string> = { traceparent };
    if (typeof tracestate === 'string' && tracestate.length <= 512) carrier.tracestate = tracestate;
    const extracted = propagator.extract(ROOT_CONTEXT, carrier, {
        get: (c, key) => c[key],
        keys: (c) => Object.keys(c),
    });
    const spanContext = trace.getSpanContext(extracted);
    if (!spanContext || !trace.isSpanContextValid(spanContext)) return null;
    return { context: spanContext };
}

/** The link an MCP message's `params._meta` asks for, if it carries a valid one. */
export function linkFromMeta(params: unknown): Link | null {
    if (!params || typeof params !== 'object') return null;
    const meta = (params as { _meta?: unknown })._meta;
    if (!meta || typeof meta !== 'object') return null;
    const { traceparent, tracestate } = meta as { traceparent?: unknown; tracestate?: unknown };
    return linkFromTraceparent(traceparent, tracestate);
}

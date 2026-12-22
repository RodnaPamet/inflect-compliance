/**
 * Redacts the URL attributes of every span as it starts.
 *
 * `withApiErrorHandling` masks the path it records itself, but Next.js opens its
 * own request span with the raw request URL in `http.target`, and a public link
 * carries its credential in that URL. A processor sees every span, whoever
 * opened it, before an exporter does.
 */
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';

import { redactUrl } from './redact-url';

/** The old and the current semantic-convention names of a request's URL. */
const URL_ATTRIBUTES = ['http.target', 'http.url', 'url.full', 'url.path'] as const;

export function urlRedactingSpanProcessor(): SpanProcessor {
    return {
        onStart(span: Span): void {
            for (const name of URL_ATTRIBUTES) {
                const value = span.attributes[name];
                if (typeof value === 'string') span.setAttribute(name, redactUrl(value));
            }
        },
        onEnd(): void {},
        forceFlush: () => Promise.resolve(),
        shutdown: () => Promise.resolve(),
    };
}

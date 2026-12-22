import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace';

import { stripLinkSecrets, withoutLinkSecrets } from './capability-route';

/**
 * Takes link secrets and query strings out of every span before it is exported.
 *
 * Our own spans are named by the API wrapper, but the framework makes spans
 * too: the root request span carries the requested path and query, and each
 * outgoing `fetch` span carries its URL in an attribute and in its name.
 *
 * Processors run in order and share the span, so this one is registered FIRST;
 * the exporter's processor then reads what is left.
 */
export class LinkSecretSpanProcessor implements SpanProcessor {
    onStart(): void {}

    onEnd(span: ReadableSpan): void {
        stripLinkSecrets(span.attributes);
        // `name` is read-only on the exported view and a plain field on the span.
        const named: { name: string } = span;
        named.name = withoutLinkSecrets(span.name);
    }

    async forceFlush(): Promise<void> {}

    async shutdown(): Promise<void> {}
}

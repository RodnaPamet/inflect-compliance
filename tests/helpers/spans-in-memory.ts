/**
 * The spans a piece of code opens, kept in memory instead of sent anywhere.
 *
 * The provider and the context manager are OpenTelemetry's own, so parents and
 * children are what a tracing backend would show. `said` is everything of them
 * that leaves the process: names, attributes, events, status messages, links and
 * scopes. A test that looks for a word searches that, not the attributes alone.
 */
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
    type ReadableSpan,
    type SpanProcessor,
} from '@opentelemetry/sdk-trace';

export interface SpanNode {
    readonly span: ReadableSpan;
    readonly children: SpanNode[];
}

export class SpansInMemory {
    private readonly exporter = new InMemorySpanExporter();
    /** The spans that began and have not ended, by id. */
    private readonly open = new Map<string, string>();

    /** Register the provider. Call it before the code under test asks for a tracer. */
    start(): void {
        trace.disable();
        context.disable();
        context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
        this.open.clear();
        const counting: SpanProcessor = {
            onStart: (span) => {
                this.open.set(span.spanContext().spanId, span.name);
            },
            onEnd: (span) => {
                this.open.delete(span.spanContext().spanId);
            },
            forceFlush: async () => {},
            shutdown: async () => {},
        };
        trace.setGlobalTracerProvider(
            new TracerProvider({ spanProcessors: [counting, new SimpleSpanProcessor({ exporter: this.exporter })] }),
        );
    }

    stop(): void {
        this.exporter.reset();
        trace.disable();
        context.disable();
    }

    /** Every span that ENDED, in the order they ended. One left open is not here. */
    all(): ReadableSpan[] {
        return this.exporter.getFinishedSpans();
    }

    /** The names of the spans that began and have not ended: a run that is over leaves none. */
    leftOpen(): string[] {
        return [...this.open.values()];
    }

    /** The spans that say this operation (`gen_ai.operation.name`), in the order they began. */
    of(operation: 'invoke_agent' | 'chat' | 'execute_tool'): ReadableSpan[] {
        return byStart(this.all().filter((s) => s.attributes['gen_ai.operation.name'] === operation));
    }

    /** The spans as trees, children in the order they began. */
    trees(): SpanNode[] {
        const spans = byStart(this.all());
        const ids = new Set(spans.map((s) => s.spanContext().spanId));
        const under = (parent: string | undefined): SpanNode[] =>
            spans
                .filter((s) => {
                    const its = s.parentSpanContext?.spanId;
                    return parent === undefined ? its === undefined || !ids.has(its) : its === parent;
                })
                .map((span) => ({ span, children: under(span.spanContext().spanId) }));
        return under(undefined);
    }

    /** The trees by name alone, for a test that reads the shape. */
    shape(): unknown[] {
        const names = (nodes: readonly SpanNode[]): unknown[] =>
            nodes.map((n) => (n.children.length === 0 ? n.span.name : [n.span.name, names(n.children)]));
        return names(this.trees());
    }

    /** Everything a backend would be sent about them, as one text. */
    said(): string {
        return JSON.stringify(
            this.all().map((s) => ({
                name: s.name,
                attributes: s.attributes,
                status: s.status,
                events: s.events,
                links: s.links,
                scope: s.instrumentationScope,
                resource: s.resource.attributes,
            })),
        );
    }
}

function byStart(spans: readonly ReadableSpan[]): ReadableSpan[] {
    const at = (s: ReadableSpan): number => s.startTime[0] * 1e9 + s.startTime[1];
    // The sort is stable and spans end in order, so two that began together keep it.
    return [...spans].sort((a, b) => at(a) - at(b));
}

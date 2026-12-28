/**
 * THE SPANS OF AN AGENT'S WORK, for every engine Inflect runs (PM roadmap 6.6d).
 *
 * Three spans, under the names of OpenTelemetry's conventions for generative
 * AI: an agent at work (`invoke_agent`), one call to a model (`chat`) and one
 * call of a tool (`execute_tool`). The Tool Runner, Managed Agents, Flue and
 * the in-app assistant all open theirs here, so a trace reads the same whichever
 * engine made it.
 *
 * ── A SPAN LEAVES THIS SYSTEM, SO IT HOLDS NO WORDS ─────────────────────────
 *
 * Spans go to a tracing backend with its own retention and access rights and
 * none of our tenant isolation. So the attributes are a CLOSED list
 * (`GEN_AI_ATTRIBUTES`): what kind of operation, which provider and model, how
 * many tokens, which tool, the agent's id, the run's id, and the CLASS of an
 * error. The facts these functions take have no field for a prompt, an answer,
 * an argument, a result or a message, so a caller has nowhere to put one. Names
 * a workspace writes (its agents', its sub-agents') have no field either.
 *
 * The type is not the only lock. Every string is also checked when it is set
 * (`NAME`): no white space, no `@` and a bounded length, so a sentence or an
 * address that reached one of these fields by mistake is left out, not sent.
 *
 * `traceOperation` (`observability/tracing.ts`) is not used for these: it puts
 * the error's message on the status and records the exception with its stack,
 * and an error out of a tool or a provider can quote what it was given. Here
 * no status carries a message and no span has an event.
 *
 * ── A SPAN NEVER CHANGES THE RUN IT DESCRIBES ───────────────────────────────
 *
 * Every call into the tracing library is made through `quiet`, so one that
 * throws loses a span and nothing else; `within` runs the work exactly once
 * whatever the library does; and `inSpan` hands back the work's own promise, so
 * nothing is awaited one tick later than before.
 *
 * ── WHERE THE NAMES COME FROM ───────────────────────────────────────────────
 *
 * The convention is still marked experimental, and the constants for these
 * names sit in the installed package's experimental part, which may change in
 * a minor release. So the names are written out here, as the Anthropic SDK
 * writes them, and `tests/unit/agentic/gen-ai-spans.test.ts` compares them with
 * the installed package's. `agent365-otlp.ts` uses the same names for its own
 * export, which is a different thing: a tenant asks for that one, for its own
 * Microsoft tenant, and it does carry content.
 */
import {
    context,
    SpanKind,
    SpanStatusCode,
    trace,
    type Attributes,
    type Span,
    type Tracer,
} from '@opentelemetry/api';

import { getTracer } from '@/lib/observability/tracing';

/** The tracer the three engines that have none of their own write to. */
const TRACER_NAME = 'inflect.agentic';

/** Every attribute these spans can carry, by the fact it says. The whole list. */
export const GEN_AI_ATTRIBUTES = {
    operation: 'gen_ai.operation.name',
    provider: 'gen_ai.provider.name',
    model: 'gen_ai.request.model',
    tokensIn: 'gen_ai.usage.input_tokens',
    tokensOut: 'gen_ai.usage.output_tokens',
    tool: 'gen_ai.tool.name',
    agentId: 'gen_ai.agent.id',
    runId: 'gen_ai.conversation.id',
    errorClass: 'error.type',
} as const;

/**
 * Who serves the model. `anthropic` is the convention's own word. The gateway
 * inside a deployment serves whatever model its operator put there, and the
 * convention has no word for that, so it goes by the name our own model
 * specifiers give it.
 */
export type GenAiProvider = 'anthropic' | 'inflect-local';

/** One agent at work: a run, one segment of it, a sub-agent, or one turn of the assistant. */
export interface AgentSpanFacts {
    /** The run's id. The assistant has no run, and says none. */
    readonly runId?: string | null;
    /** The registered agent's id, never its name: a workspace writes the name. */
    readonly agentId?: string | null;
    readonly provider?: GenAiProvider | null;
}

/** One call to a model. */
export interface ModelCallFacts {
    readonly runId?: string | null;
    readonly provider?: GenAiProvider | null;
    /** The model asked for. */
    readonly model?: string | null;
}

/** One call of a tool. */
export interface ToolCallFacts {
    readonly runId?: string | null;
    /** A tool the caller KNOWS, never the name a model wrote: that is the model's text. */
    readonly tool: string;
}

/** What a model call spent. `tokensIn` counts what was read from and written to a cache too. */
export interface TokenCount {
    readonly tokensIn?: number;
    readonly tokensOut?: number;
}

/** How a piece of work ended, for the span that describes it. */
export type Ending = 'DONE' | 'FAILED' | 'STOPPED';

/** One open span. It ends once: whatever comes first counts, and the rest does nothing. */
export interface GenAiSpan {
    /** Do the work with this span as the parent of every span opened in it. */
    within<T>(work: () => T): T;
    /** It went well. */
    end(tokens?: TokenCount): void;
    /** It failed. The error's class goes on the span and nothing else of it. */
    fail(error?: unknown, tokens?: TokenCount): void;
    /** The run was stopped while this was open: it neither went well nor failed. */
    stop(tokens?: TokenCount): void;
}

/** What only Flue's spans carry, beside the convention's names. Ids and names, closed as well. */
export type FlueAttribute =
    | 'flue.operation'
    | 'flue.operation_id'
    | 'flue.operation_kind'
    | 'flue.turn_id'
    | 'flue.tool'
    | 'flue.tool_call_id'
    | 'flue.task_id'
    | 'flue.phase';

/** Flue's own tracer and attributes (`flue/telemetry.ts`), which its spans keep. */
export interface FlueSpanFacts {
    readonly tracer: Tracer;
    readonly attributes: Readonly<Partial<Record<FlueAttribute, string>>>;
}

/** A name or an id: no white space, so no sentence is one; no `@`, so no address is; longer than none of ours is. */
const NAME = /^[\w.:/-]{1,256}$/;

/** A class name. Three letters at least, so a minified one ("a", "Xt") says nothing instead. */
const CLASS_NAME = /^[A-Za-z_]\w{2,63}$/;

/** The convention's word for an error that has no class to name. */
const OTHER_ERROR = '_OTHER';

const nameOrNothing = (value: string | null | undefined): string | undefined =>
    typeof value === 'string' && NAME.test(value) ? value : undefined;

const countOrNothing = (value: number | undefined): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** Call into the tracing library. What it throws is lost with the span it was about. */
function quiet<T>(call: () => T): T | undefined {
    try {
        return call();
    } catch {
        return undefined;
    }
}

/** An error of any realm: Node's own and an abort's `DOMException` are not always instances of this one's `Error`. */
function isError(value: unknown): value is Error {
    return value instanceof Error || /^\[object (?:Error|DOMException)\]$/.test(Object.prototype.toString.call(value));
}

/**
 * The class of an error, never its message.
 *
 * `name` first, since our own errors set it. The Anthropic SDK's do not (a
 * `RateLimitError` is named "Error"), so the constructor's name is asked next.
 */
export function errorClassOf(error: unknown): string {
    if (!isError(error)) return OTHER_ERROR;
    const known = [error.name, error.constructor?.name].find(
        (name) => typeof name === 'string' && name !== 'Error' && CLASS_NAME.test(name),
    );
    return known ?? 'Error';
}

/** Whose model a specifier's route is served by, or nothing for a route this build does not know. */
export function providerOfRoute(route: string): GenAiProvider | null {
    if (route === 'inflect-external') return 'anthropic';
    if (route === 'inflect-local') return 'inflect-local';
    return null;
}

/** The provider and the model of a `"<route>/<model>"` specifier, the form Flue and the assistant use. */
export function modelOfSpecifier(specifier: string | undefined): Pick<ModelCallFacts, 'provider' | 'model'> {
    const slash = specifier?.indexOf('/') ?? -1;
    if (specifier === undefined || slash <= 0) return {};
    return { provider: providerOfRoute(specifier.slice(0, slash)), model: specifier.slice(slash + 1) };
}

/** How a run's segment ended, from the status it left on the run. */
export function endingOfRun(outcome: { readonly status: string }): Ending {
    switch (outcome.status) {
        case 'COMPLETED':
        // Waiting for a person is what this segment was to come to.
        case 'AWAITING_APPROVAL':
            return 'DONE';
        case 'ABORTED':
        case 'PAUSED':
        // Another worker, or a person's resume, goes on with it.
        case 'RUNNING':
            return 'STOPPED';
        default:
            return 'FAILED';
    }
}

/** A span that could not be opened: the work goes on without one. */
const NO_SPAN: GenAiSpan = { within: (work) => work(), end: () => {}, fail: () => {}, stop: () => {} };

/** An agent at work. Its model calls, tool calls and sub-agents are its children. */
export function startAgentSpan(facts: AgentSpanFacts, flue?: FlueSpanFacts): GenAiSpan {
    return open('invoke_agent', undefined, SpanKind.INTERNAL, facts, flue);
}

/** One call to a model: opened as the request is about to leave, ended when the reply is in. */
export function startModelCallSpan(facts: ModelCallFacts, flue?: FlueSpanFacts): GenAiSpan {
    return open('chat', facts.model, SpanKind.CLIENT, facts, flue);
}

/** One call of a tool, from its start to its result: a wait in a queue before it is not part of it. */
export function startToolCallSpan(facts: ToolCallFacts, flue?: FlueSpanFacts): GenAiSpan {
    return open('execute_tool', facts.tool, SpanKind.INTERNAL, facts, flue);
}

/** Flue's three kinds of work the convention has no word for. They carry its own attributes only. */
export function startFlueSpan(name: 'flue.submission' | 'flue.task' | 'flue.coordinator', flue: FlueSpanFacts): GenAiSpan {
    return begin(name, SpanKind.INTERNAL, {}, flue);
}

/**
 * Do one piece of work inside its span, and end the span when the work settles.
 * What comes back is the work's OWN promise, not a new one, so the caller
 * awaits exactly what it awaited before there was a span.
 */
export function inSpan<P extends PromiseLike<unknown>>(
    span: GenAiSpan,
    work: () => P,
    read: {
        /** What the settled value spent. */
        readonly tokens?: (value: Awaited<P>) => TokenCount | undefined;
        /** How the settled value says it ended. Without it, a value is a good end. */
        readonly ending?: (value: Awaited<P>) => Ending;
        /** Asked when it throws: had the run been stopped by then? */
        readonly stopped?: () => boolean;
    } = {},
): P {
    const failed = (error: unknown): void => {
        if (quiet(() => read.stopped?.()) === true) span.stop();
        else span.fail(error);
    };
    let promise: P;
    try {
        promise = span.within(work);
    } catch (error) {
        failed(error);
        throw error;
    }
    quiet(() =>
        promise.then((settled) => {
            const value = settled as Awaited<P>;
            const ending = quiet(() => read.ending?.(value)) ?? 'DONE';
            const tokens = quiet(() => read.tokens?.(value));
            if (ending === 'STOPPED') span.stop(tokens);
            else if (ending === 'FAILED') span.fail(undefined, tokens);
            else span.end(tokens);
        }, failed),
    );
    return promise;
}

function open(
    operation: 'invoke_agent' | 'chat' | 'execute_tool',
    subject: string | null | undefined,
    kind: SpanKind,
    facts: AgentSpanFacts & ModelCallFacts & Partial<ToolCallFacts>,
    flue: FlueSpanFacts | undefined,
): GenAiSpan {
    const about = nameOrNothing(subject);
    return begin(
        about === undefined ? operation : `${operation} ${about}`,
        kind,
        {
            [GEN_AI_ATTRIBUTES.operation]: operation,
            [GEN_AI_ATTRIBUTES.provider]: facts.provider,
            [GEN_AI_ATTRIBUTES.model]: facts.model,
            [GEN_AI_ATTRIBUTES.tool]: facts.tool,
            [GEN_AI_ATTRIBUTES.agentId]: facts.agentId,
            [GEN_AI_ATTRIBUTES.runId]: facts.runId,
        },
        flue,
    );
}

function begin(name: string, kind: SpanKind, own: Record<string, string | null | undefined>, flue: FlueSpanFacts | undefined): GenAiSpan {
    const attributes: Attributes = {};
    for (const [key, value] of Object.entries({ ...own, ...flue?.attributes })) {
        const said = nameOrNothing(value);
        if (said !== undefined) attributes[key] = said;
    }
    const span = quiet(() => (flue?.tracer ?? getTracer(TRACER_NAME)).startSpan(name, { kind, attributes }));
    return span === undefined ? NO_SPAN : handleOf(span, flue !== undefined);
}

function handleOf(span: Span, isFlue: boolean): GenAiSpan {
    let ended = false;
    const close = (tokens: TokenCount | undefined, mark: () => void): void => {
        if (ended) return;
        ended = true;
        quiet(() => {
            const tokensIn = countOrNothing(tokens?.tokensIn);
            const tokensOut = countOrNothing(tokens?.tokensOut);
            if (tokensIn !== undefined) span.setAttribute(GEN_AI_ATTRIBUTES.tokensIn, tokensIn);
            if (tokensOut !== undefined) span.setAttribute(GEN_AI_ATTRIBUTES.tokensOut, tokensOut);
        });
        quiet(mark);
        quiet(() => span.end());
    };
    return {
        within: (work) => workWithin(span, work),
        end: (tokens) =>
            close(tokens, () => {
                span.setStatus({ code: SpanStatusCode.OK });
            }),
        fail: (error, tokens) =>
            close(tokens, () => {
                span.setAttribute(GEN_AI_ATTRIBUTES.errorClass, errorClassOf(error));
                // Flue's spans said this before the convention's name was on them.
                if (isFlue) {
                    span.setAttributes({
                        error: true,
                        'flue.error_kind': isError(error) ? (nameOrNothing(error.name) ?? 'Error') : 'unknown',
                    });
                }
                // The code alone: a status message is where an error's text gets out.
                span.setStatus({ code: SpanStatusCode.ERROR });
            }),
        // No status: the convention's "unset", for work nobody finished.
        stop: (tokens) => close(tokens, () => {}),
    };
}

/** Run the work once with the span active, also when the tracing library's context fails around it. */
function workWithin<T>(span: Span, work: () => T): T {
    const ran: { outcome?: { readonly value: T } | { readonly thrown: unknown } } = {};
    quiet(() =>
        context.with(trace.setSpan(context.active(), span), () => {
            try {
                ran.outcome = { value: work() };
            } catch (thrown) {
                ran.outcome = { thrown };
            }
        }),
    );
    if (ran.outcome === undefined) return work();
    if ('thrown' in ran.outcome) throw ran.outcome.thrown;
    return ran.outcome.value;
}

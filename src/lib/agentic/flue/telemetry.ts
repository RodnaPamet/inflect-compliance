import { instrument, type FlueExecutionContext, type FlueExecutionOperation } from '@flue/runtime';
import type { Tracer } from '@opentelemetry/api';

import { gateDelegation, guardDelegateResult } from './delegation-gate';
import { readRunBinding, type FlueRunBinding } from './run-binding';

import {
    modelOfSpecifier,
    startAgentSpan,
    startFlueSpan,
    startModelCallSpan,
    startToolCallSpan,
    type FlueAttribute,
    type FlueSpanFacts,
    type GenAiSpan,
} from '@/lib/agentic/gen-ai-spans';
import { getTracer } from '@/lib/observability/tracing';

/**
 * FLUE SPANS ON THE EXISTING PIPELINE — and nothing else on it.
 *
 * ── ESM-ONLY. REACHED BY DYNAMIC IMPORT ONLY ────────────────────────────────
 *
 * Value-imports `@flue/runtime`. See `providers.ts` for the boundary rule and
 * `tests/guards/flue-esm-modules-stay-off-the-static-graph.test.ts` for what
 * enforces it.
 *
 * ── NO SECOND EXPORTER ──────────────────────────────────────────────────────
 *
 * The plan is explicit: Flue telemetry goes "into the EXISTING pipeline; no
 * second exporter". So this installs no SDK, registers no processor and owns
 * no transport. It takes `getTracer` — the same tracer every usecase and job
 * already writes to — and emits spans through it, which is what makes a Flue
 * run appear in the same trace as the HTTP request or job that started it
 * rather than in a parallel universe with its own sampling and its own
 * credentials.
 *
 * ── THE OBSERVATION STREAM IS A CONTENT FIREHOSE, AND IS NOT FORWARDED ──────
 *
 * `FlueObservationDetail` carries `agentInput`, `agentOutput` (with its
 * `text`), `args` and `effectiveResult`: the model's prompt, the model's
 * answer, and every tool's arguments and results. `@flue/runtime/telemetry`
 * ships helpers — `inputMessages`, `outputMessages`, `contentAttribute` —
 * whose whole purpose is to put that on spans, and adopting them is the
 * obvious reading of "wire up the telemetry".
 *
 * It is the wrong one here. Spans leave this system: they go to a tracing
 * backend with its own retention, its own access control and no tenant
 * isolation of ours. Putting tenant evidence and model output there would
 * defeat `no-raw-prompt-logging`, which exists to keep exactly this content
 * out of the one destination that is plaintext, exportable and outside the
 * encrypted-field manifest — and it would do it through a channel nobody
 * reviews, because a span is not a log line anyone greps.
 *
 * So `observe` is deliberately empty. The INTERCEPTOR is where the value is:
 * it sees the operation's SHAPE — an agent turn, a model call, a tool by name
 * — which is what an operator debugging a slow or looping run actually needs,
 * and it carries no content by construction.
 */

/**
 * Attributes for one operation — IDENTIFIERS AND NAMES ONLY.
 *
 * Every value here is a ULID, a tool name from our own catalogue, or a member
 * of a closed union. None is derived from model output or tenant data. A field
 * added to `FlueExecutionOperation` upstream does NOT appear here by default:
 * this switch names what it forwards, so a new one is a deliberate decision
 * rather than an inherited leak.
 */
function attributesFor(op: FlueExecutionOperation): Partial<Record<FlueAttribute, string>> {
    switch (op.type) {
        case 'agent':
            return {
                'flue.operation': op.type,
                'flue.operation_id': op.operationId,
                'flue.operation_kind': op.operationKind,
            };
        case 'model':
            return { 'flue.operation': op.type, 'flue.turn_id': op.turnId };
        case 'tool':
            return {
                'flue.operation': op.type,
                'flue.tool': op.toolName,
                'flue.tool_call_id': op.toolCallId,
            };
        case 'task':
            return { 'flue.operation': op.type, 'flue.task_id': op.taskId };
        case 'coordinator':
            return { 'flue.operation': op.type, 'flue.phase': op.phase };
    }
}

/**
 * The span of one operation. An agent's work, a model call and a tool call are
 * the shared spans every engine opens (`gen-ai-spans.ts`), with Flue's own
 * attributes beside the convention's.
 *
 * AN AGENT'S WORK IS NOT EVERY `agent` OPERATION. The runtime opens one for the
 * submission it was handed and, inside it, one for the session that does the
 * work, and only the second knows an operation of its own (`ctx.operationId`).
 * Called an agent's work both times, every run would count twice, so the outer
 * one is named for what it is.
 */
function openSpan(
    operation: FlueExecutionOperation,
    ctx: FlueExecutionContext,
    binding: FlueRunBinding | undefined,
    tracer: Tracer,
): GenAiSpan {
    const flue: FlueSpanFacts = { tracer, attributes: attributesFor(operation) };
    // The run's id is the instance's. A sub-agent works for the run it is part of.
    const runId = ctx.instanceId;
    const worker = ctx.taskId === undefined ? undefined : binding?.workerModelSpecifier;
    const model = modelOfSpecifier(worker ?? binding?.modelSpecifier);
    switch (operation.type) {
        case 'agent':
            if (ctx.operationId === undefined) return startFlueSpan('flue.submission', flue);
            return startAgentSpan(
                // The agent's id is the run's agent's, so not a sub-agent's: it has none.
                { runId, agentId: ctx.taskId === undefined ? binding?.agentId : null, provider: model.provider },
                flue,
            );
        case 'model':
            return startModelCallSpan({ runId, ...model }, flue);
        case 'tool':
            return startToolCallSpan({ runId, tool: operation.toolName }, flue);
        case 'task':
            return startFlueSpan('flue.task', flue);
        case 'coordinator':
            return startFlueSpan('flue.coordinator', flue);
    }
}

/**
 * The span of each model call this process has begun, by its operation (#4196).
 *
 * The runtime intercepts one model call several times, all with the SAME
 * operation object: once to open the provider stream, then once for every
 * chunk the stream yields and once for its result (`wrapProviderStream`). Only
 * the first is the call. So the first sight asks the run whether it may be made
 * and opens its span, and every later one goes on inside that span: asking on
 * each read the kill switch eight times per call, and a span for each made a
 * long answer hundreds of `chat` spans, measured against the faux provider.
 *
 * Keyed on the object, not the turn id. A transient retry builds a fresh
 * operation for the same turn, and a retry is a new call to the provider, so
 * it is asked again. A `WeakMap`, so a finished call's operation is not held.
 * `tests/flue/interceptor-asks-before-each-model-call.test.ts` pins one ask
 * per call and `tests/flue/telemetry-spans.test.ts` one span, so a runtime that
 * changed either half of this fails there.
 */
const MODEL_CALL_SPANS = new WeakMap<FlueExecutionOperation, GenAiSpan>();

/**
 * The model calls begun under each agent operation that is still going on, by
 * its id. A call whose stream is given back unread, because something between two
 * pieces of the answer threw, is never asked for its result, so the operation
 * around it closes what is open (`telemetry-closes-a-dropped-call.test.ts`). An
 * abort and a shutdown are not that case: the runtime still reads the result.
 */
const CALLS_UNDER = new Map<string, Set<GenAiSpan>>();

/** End, as stopped, the model calls an agent operation leaves open. Nothing for any other operation. */
function closeCallsOf(operation: FlueExecutionOperation): void {
    if (operation.type !== 'agent') return;
    for (const call of CALLS_UNDER.get(operation.operationId) ?? []) call.stop();
    CALLS_UNDER.delete(operation.operationId);
}

/** The settled reply of a model call: how it stopped and what it spent. Its text is never read. */
interface SettledReply {
    readonly stopReason: string;
    readonly usage?: Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number>>;
}

function isSettledReply(value: unknown): value is SettledReply {
    return typeof value === 'object' && value !== null && typeof (value as SettledReply).stopReason === 'string';
}

/**
 * End the span of an operation that returned.
 *
 * A model call has not ended while what came back is the stream or one piece of
 * it: only its settled reply ends it. pi-ai reports a failed call as a reply
 * that says so and throws nothing; the reply carries the provider's message,
 * which is not read, and no class, so none is named.
 */
function endSpan(operation: FlueExecutionOperation, span: GenAiSpan, result: unknown): void {
    if (operation.type !== 'model') return span.end();
    if (!isSettledReply(result)) return;
    // `input` leaves out what was read from and written to a cache.
    const spent = result.usage;
    const tokens = spent && {
        tokensIn: (spent.input ?? 0) + (spent.cacheRead ?? 0) + (spent.cacheWrite ?? 0),
        tokensOut: spent.output,
    };
    if (result.stopReason === 'aborted') span.stop(tokens);
    else if (result.stopReason === 'error') span.fail(undefined, tokens);
    else span.end(tokens);
}

/**
 * Install the instrumentation. Returns the disposer `instrument` hands back.
 *
 * Called once per process, beside `start()`. `instrument` throws
 * `InstrumentationAlreadyInstalledError` on a second install, which is why the
 * caller memoises the boot rather than installing per run.
 */
export function installFlueTelemetry(): () => Promise<void> {
    const tracer = getTracer('inflect.agentic.flue');

    return instrument({
        // NOTHING. See the header: this stream carries prompts, model output,
        // tool arguments and tool results, and a span is not a place any of
        // that may go. Empty rather than absent because the interface requires
        // a subscriber, and an empty one that says why is better than a
        // forwarding one nobody re-reads.
        observe: () => {},

        // ── ONE INTERCEPTOR, TWO CONCERNS ──────────────────────────────
        //
        // `instrument()` throws `InstrumentationAlreadyInstalledError` on a
        // second install, so there is exactly one interceptor per process and
        // anything that needs the seam composes HERE. The delegation gate
        // (#3473) is the second thing that needs it.
        //
        // The gate runs INSIDE the span rather than before it, so a refused
        // delegation is traced as an attempt that failed. A gate outside would
        // make the one operation an operator most wants to see invisible
        // precisely when it was declined.
        interceptor: async (operation, ctx, next) => {
            const binding = ctx.instanceId ? readRunBinding(ctx.instanceId) : undefined;
            const begun = MODEL_CALL_SPANS.get(operation);
            const span = begun ?? openSpan(operation, ctx, binding, tracer);
            const isNewModelCall = operation.type === 'model' && begun === undefined;
            if (isNewModelCall) {
                MODEL_CALL_SPANS.set(operation, span);
                if (ctx.operationId) CALLS_UNDER.get(ctx.operationId)?.add(span);
            }
            if (operation.type === 'agent') CALLS_UNDER.set(operation.operationId, new Set());
            return span.within(async () => {
                try {
                    // THE KILL SWITCH AND THE CAPS, BEFORE EVERY MODEL CALL
                    // (#4196). Inside the span, so a call refused here is
                    // traced as an attempt that failed. THROWS to refuse,
                    // and then `next()` never runs: nothing is sent.
                    if (isNewModelCall) await binding?.beforeModelCall?.();
                    // THROWS to refuse, which fails the `task` tool call
                    // with a message addressed to the model. Returns
                    // immediately for everything that is not a delegation.
                    //
                    // THE SPAN'S LOWER BOUND, held in THIS frame (#3473
                    // part 3). Two delegations in one turn are two
                    // interceptor invocations, so each keeps its own —
                    // which is why no map and no key are needed, and why
                    // concurrent fan-out cannot mix them up.
                    const fromSeq = gateDelegation(operation, ctx, binding?.currentLedgerSeq);
                    const result = await next();
                    // AND THE ANSWER ON THE WAY BACK (#3473). The delegate's
                    // reads ran the parent's wrapper and were scanned there;
                    // its own composed answer crosses into the parent's
                    // context as the `task` tool's result, which our wrapper
                    // never sees because `task` is the runtime's tool.
                    //
                    // The binding is read HERE rather than passed, because
                    // the interceptor is per-process and the guard is
                    // per-run — `ctx.instanceId` is the run id.
                    await guardDelegateResult(
                        operation,
                        ctx,
                        result,
                        binding?.guardDelegateOutput,
                        // AND RECORD IT (#3473 part 3) — passed together so
                        // the gate can record a REFUSED answer before the
                        // guard's throw propagates. Two separate calls here
                        // would record only the delegations that went well.
                        binding?.onDelegationComplete,
                        fromSeq,
                    );
                    closeCallsOf(operation);
                    endSpan(operation, span, result);
                    return result;
                } catch (err) {
                    closeCallsOf(operation);
                    // The error's CLASS, never its message or its stack: a
                    // stack from a tool can quote the arguments it was called
                    // with.
                    span.fail(err);
                    throw err;
                }
            });
        },

        dispose: () => {},
    });
}

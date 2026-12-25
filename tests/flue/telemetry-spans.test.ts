/**
 * WHAT A FLUE RUN'S TRACE HOLDS (6.6d).
 *
 * Flue is the one engine that opens its spans from a hook of the runtime's, not
 * where our code makes the call, so what the runtime calls "an operation" and
 * how often it asks decide what a trace shows. Two things were wrong before
 * this file and no test saw them: one call to the model made a `chat` span for
 * every piece of its stream, and one run made two `invoke_agent` spans. So the
 * whole tree is held here, by name, against the real interceptor and the real
 * runtime, with only the model's answers scripted.
 *
 * That the interceptor calls the run's hooks is `telemetry-interceptor-runs`.
 */
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import { init } from '@flue/runtime';
import { start } from '@flue/runtime/node';
import { SpanStatusCode } from '@opentelemetry/api';
import * as v from 'valibot';

import { SpansInMemory } from '../helpers/spans-in-memory';

import { InflectAgent } from '@/lib/agentic/flue/agent';
import { _resetDelegationCounts, releaseDelegationCounts } from '@/lib/agentic/flue/delegation-gate';
import { bindRun, releaseRun, type FlueRunBinding } from '@/lib/agentic/flue/run-binding';
import { installFlueTelemetry } from '@/lib/agentic/flue/telemetry';

const WORD = 'Velmora';
const SUPERVISOR = 'supervisor-model';
const WORKER = 'worker-model';
const AGENT = 'cmagent0001';

const spans = new SpansInMemory();
beforeEach(() => {
    _resetDelegationCounts();
    // Before the install, which asks for its tracer once.
    spans.start();
});
afterEach(() => {
    const leftOpen = spans.leftOpen();
    spans.stop();
    expect(leftOpen).toEqual([]);
});

interface Script {
    readonly runId: string;
    readonly replies: FauxResponseStep[];
    readonly binding?: Partial<FlueRunBinding>;
    /** Slows the answer down, so that a call can be cut off while it streams. */
    readonly tokensPerSecond?: number;
    /** Called once the run is under way. */
    readonly meanwhile?: (agent: { abort(): Promise<void> }, runtime: { stop(): Promise<void> }) => Promise<void | 'shut down'>;
}

/** Run the script through the production interceptor. Returns what the run threw, if it did. */
async function drive(script: Script): Promise<unknown> {
    const faux = fauxProvider({ models: [{ id: SUPERVISOR }, { id: WORKER }], tokensPerSecond: script.tokensPerSecond });
    faux.setResponses(script.replies);
    bindRun(script.runId, {
        tools: [
            {
                name: 'echo',
                description: `Says what ${WORD} said.`,
                input: v.object({ text: v.string() }),
                annotations: { readOnlyHint: true, destructiveHint: false, title: 'Echo' },
                run: async () => `${WORD} said it`,
            },
        ],
        skills: [],
        modelSpecifier: `${faux.provider.id}/${SUPERVISOR}`,
        workerModelSpecifier: `${faux.provider.id}/${WORKER}`,
        agentId: AGENT,
        maxSubagentsPerTurn: 3,
        ...script.binding,
    });
    const dispose = installFlueTelemetry();
    const flue = await start({ agents: [InflectAgent], providers: [faux.provider] });
    try {
        const agent = init(InflectAgent, { id: script.runId });
        const sent = await agent.dispatch({ message: `Ask ${WORD}`, initialData: { runId: script.runId } });
        const read = agent.read(sent).then(
            () => undefined,
            (err: unknown) => err,
        );
        // A runtime that has shut down answers nobody any more, so there is nothing to wait for.
        return (await script.meanwhile?.(agent, flue)) === 'shut down' ? undefined : await read;
    } finally {
        await flue.stop();
        await dispose();
        releaseRun(script.runId);
        releaseDelegationCounts(script.runId);
    }
}

const answer = (): FauxResponseStep => fauxAssistantMessage(`${WORD} has answered at some length, in a good many pieces of a stream.`);
const callEcho = (): FauxResponseStep => fauxAssistantMessage([fauxToolCall('echo', { text: WORD })]);
const delegate = (): FauxResponseStep => fauxAssistantMessage([fauxToolCall('task', { prompt: `Ask ${WORD}`, agent: 'risk_analyst' })]);

describe('the trace of a Flue run', () => {
    it('is one run with one span for each call to the model and each tool, and no words', async () => {
        expect(await drive({ runId: 'tree', replies: [callEcho(), answer()] })).toBeUndefined();

        const run = ['invoke_agent', [`chat ${SUPERVISOR}`, 'execute_tool echo', `chat ${SUPERVISOR}`]];
        expect(JSON.stringify(spans.shape())).toContain(JSON.stringify(run));
        expect(spans.of('invoke_agent')).toHaveLength(1);
        expect(spans.of('chat')).toHaveLength(2);

        const [agent] = spans.of('invoke_agent');
        expect(agent.attributes).toMatchObject({
            'gen_ai.conversation.id': 'tree',
            'gen_ai.agent.id': AGENT,
            // Flue's own attributes stay beside the convention's.
            'flue.operation': 'agent',
            'flue.operation_id': expect.any(String),
        });
        for (const call of spans.of('chat')) {
            expect(call.attributes).toMatchObject({
                'gen_ai.conversation.id': 'tree',
                'gen_ai.request.model': SUPERVISOR,
                'gen_ai.usage.input_tokens': expect.any(Number),
                'gen_ai.usage.output_tokens': expect.any(Number),
                'flue.turn_id': expect.any(String),
            });
            expect(call.attributes['gen_ai.usage.input_tokens']).toBeGreaterThan(0);
            expect(call.attributes['gen_ai.usage.output_tokens']).toBeGreaterThan(0);
            expect(call.status).toEqual({ code: SpanStatusCode.OK });
        }
        const [tool] = spans.of('execute_tool');
        expect(tool.attributes).toMatchObject({
            'gen_ai.conversation.id': 'tree',
            'gen_ai.tool.name': 'echo',
            'flue.tool': 'echo',
            'flue.tool_call_id': expect.any(String),
        });
        expect(spans.said()).not.toContain(WORD);
    });

    it('the runtime\'s own submission is a span of its own and not a second run', async () => {
        await drive({ runId: 'outer', replies: [answer()] });

        const submissions = spans.all().filter((s) => s.name === 'flue.submission');
        expect(submissions).toHaveLength(1);
        expect(Object.keys(submissions[0].attributes).filter((k) => !k.startsWith('flue.'))).toEqual([]);
        expect(spans.of('invoke_agent')[0].parentSpanContext?.spanId).toBe(submissions[0].spanContext().spanId);
    });

    it('a delegate\'s work is nested in the call that asked for it, on its own model and under no agent\'s id', async () => {
        await drive({ runId: 'nested', replies: [delegate(), answer(), answer()] });

        const [parent, worker] = spans.of('invoke_agent');
        expect(spans.of('invoke_agent')).toHaveLength(2);
        expect(parent.attributes['gen_ai.agent.id']).toBe(AGENT);
        expect(worker.attributes).not.toHaveProperty('gen_ai.agent.id');
        expect(worker.attributes['gen_ai.conversation.id']).toBe('nested');

        const byId = new Map(spans.all().map((s) => [s.spanContext().spanId, s]));
        const above = (id: string | undefined): string[] => {
            const span = id === undefined ? undefined : byId.get(id);
            return span ? [span.name, ...above(span.parentSpanContext?.spanId)] : [];
        };
        expect(above(worker.parentSpanContext?.spanId)).toEqual(expect.arrayContaining(['execute_tool task', 'invoke_agent']));
        expect(spans.of('chat').map((s) => s.attributes['gen_ai.request.model'])).toEqual([SUPERVISOR, WORKER, SUPERVISOR]);
        expect(spans.said()).not.toContain(WORD);
    });

    it('a tool that fails says its error\'s class and not its message', async () => {
        class ForbiddenError extends Error {}
        const refuses: FlueRunBinding['tools'][number] = {
            name: 'echo',
            description: 'Refuses.',
            input: v.object({ text: v.string() }),
            annotations: { readOnlyHint: true, destructiveHint: false, title: 'Echo' },
            run: async () => {
                throw new ForbiddenError(`no access to ${WORD}`);
            },
        };
        await drive({ runId: 'refused', replies: [callEcho(), answer()], binding: { tools: [refuses] } });

        const [tool] = spans.of('execute_tool');
        expect(tool.status).toEqual({ code: SpanStatusCode.ERROR });
        // Flue's own two attributes say what they said before: the error's `name`, which this class does not set.
        expect(tool.attributes).toMatchObject({ 'error.type': 'ForbiddenError', error: true, 'flue.error_kind': 'Error' });
        expect(tool.events).toEqual([]);
        expect(spans.said()).not.toContain(WORD);
    });

    it('a model call the provider failed is a failed call, without what the provider wrote', async () => {
        await drive({
            runId: 'failed',
            replies: [fauxAssistantMessage('', { stopReason: 'error', errorMessage: `invalid_request: ${WORD} is not allowed` })],
        });

        const [call] = spans.of('chat');
        expect(call.status).toEqual({ code: SpanStatusCode.ERROR });
        expect(call.attributes['error.type']).toBe('_OTHER');
        expect(spans.said()).not.toContain(WORD);
    });

    it('a call the run refuses to make is one failed call, and nothing was sent', async () => {
        class Stopped extends Error {}
        await drive({
            runId: 'halted',
            replies: [answer()],
            binding: {
                beforeModelCall: async () => {
                    throw new Stopped(`${WORD} was stopped`);
                },
            },
        });

        expect(spans.of('chat')).toHaveLength(1);
        expect(spans.of('chat')[0].attributes['error.type']).toBe('Stopped');
        expect(spans.of('chat')[0].attributes).not.toHaveProperty('gen_ai.usage.input_tokens');
        expect(spans.said()).not.toContain(WORD);
    });

    it.each<[string, Script['meanwhile'] & object]>([
        ['a person stops it', (agent) => agent.abort()],
        ['the process shuts down', (_agent, runtime) => runtime.stop().then(() => 'shut down' as const)],
    ])('a call cut off while the model answers, because %s, ends as stopped and leaves no span open', async (_why, cut) => {
        await drive({
            runId: 'cut-off',
            replies: [answer()],
            tokensPerSecond: 20,
            meanwhile: async (agent, runtime) => {
                for (let i = 0; i < 400 && !spans.leftOpen().includes(`chat ${SUPERVISOR}`); i += 1) {
                    await new Promise((resolve) => setTimeout(resolve, 5));
                }
                expect(spans.leftOpen()).toContain(`chat ${SUPERVISOR}`);
                return cut(agent, runtime);
            },
        });

        const [call] = spans.of('chat');
        expect(call.status).toEqual({ code: SpanStatusCode.UNSET });
        expect(call.attributes).not.toHaveProperty('error.type');
        expect(spans.of('invoke_agent')).toHaveLength(1);
        expect(spans.said()).not.toContain(WORD);
    });
});

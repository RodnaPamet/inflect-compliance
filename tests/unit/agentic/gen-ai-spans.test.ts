/**
 * The spans of an agent's work (`src/lib/agentic/gen-ai-spans.ts`, 6.6d): what
 * they say, what they cannot say, and that they never change the work they
 * describe. The spans are OpenTelemetry's own, kept in memory.
 *
 * Which engine opens which span is held in each engine's own suite
 * (`tool-runner-driver`, `managed-agents-driver`, `assistant-loop-spans`,
 * `tests/flue/telemetry-spans`).
 */
import { context, SpanKind, SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import * as conventions from '@opentelemetry/semantic-conventions/incubating';

import { FLUE_PROVIDER_IDS } from '@/lib/agentic/flue/model-selection';
import {
    endingOfRun,
    errorClassOf,
    GEN_AI_ATTRIBUTES,
    inSpan,
    modelOfSpecifier,
    providerOfRoute,
    startAgentSpan,
    startFlueSpan,
    startModelCallSpan,
    startToolCallSpan,
    type FlueSpanFacts,
} from '@/lib/agentic/gen-ai-spans';

import { SpansInMemory } from '../../helpers/spans-in-memory';

const spans = new SpansInMemory();
beforeEach(() => spans.start());
afterEach(() => {
    jest.restoreAllMocks();
    spans.stop();
});

/** A sentence somebody wrote: no span may ever hold it. */
const WORDS = 'the Velmora contract ends in June';
const only = () => {
    expect(spans.all()).toHaveLength(1);
    return spans.all()[0];
};

describe('the names are the convention\'s', () => {
    it('each is the one the installed package gives', () => {
        expect(GEN_AI_ATTRIBUTES).toEqual({
            operation: conventions.ATTR_GEN_AI_OPERATION_NAME,
            provider: conventions.ATTR_GEN_AI_PROVIDER_NAME,
            model: conventions.ATTR_GEN_AI_REQUEST_MODEL,
            tokensIn: conventions.ATTR_GEN_AI_USAGE_INPUT_TOKENS,
            tokensOut: conventions.ATTR_GEN_AI_USAGE_OUTPUT_TOKENS,
            tool: conventions.ATTR_GEN_AI_TOOL_NAME,
            agentId: conventions.ATTR_GEN_AI_AGENT_ID,
            runId: conventions.ATTR_GEN_AI_CONVERSATION_ID,
            errorClass: conventions.ATTR_ERROR_TYPE,
        });
        // A constant the package does not have is `undefined` on both sides of nothing.
        expect(Object.values(GEN_AI_ATTRIBUTES).every((name) => typeof name === 'string' && name.length > 0)).toBe(true);
    });

    it('so are the three operations, and the provider it has a word for', () => {
        startAgentSpan({}).end();
        startModelCallSpan({ provider: 'anthropic' }).end();
        startToolCallSpan({ tool: 'list_risks' }).end();
        expect(spans.all().map((s) => s.attributes['gen_ai.operation.name'])).toEqual([
            conventions.GEN_AI_OPERATION_NAME_VALUE_INVOKE_AGENT,
            conventions.GEN_AI_OPERATION_NAME_VALUE_CHAT,
            conventions.GEN_AI_OPERATION_NAME_VALUE_EXECUTE_TOOL,
        ]);
        expect(spans.all()[1].attributes['gen_ai.provider.name']).toBe(conventions.GEN_AI_PROVIDER_NAME_VALUE_ANTHROPIC);
    });

    it('the routes are the ids the model selection hands out', () => {
        expect(providerOfRoute(FLUE_PROVIDER_IDS.external)).toBe('anthropic');
        expect(providerOfRoute(FLUE_PROVIDER_IDS.local)).toBe('inflect-local');
        expect(providerOfRoute('some-other-route')).toBeNull();
        expect(modelOfSpecifier('inflect-local/meta-llama/Llama-3.3-70B')).toEqual({
            provider: 'inflect-local',
            model: 'meta-llama/Llama-3.3-70B',
        });
        expect(modelOfSpecifier('no-route')).toEqual({});
        expect(modelOfSpecifier(undefined)).toEqual({});
    });
});

describe('what each span says, whole', () => {
    it('an agent at work', () => {
        startAgentSpan({ runId: 'run_1', agentId: 'agent_1', provider: 'anthropic' }).end();
        const span = only();
        expect(span.name).toBe('invoke_agent');
        expect(span.kind).toBe(SpanKind.INTERNAL);
        expect(span.status).toEqual({ code: SpanStatusCode.OK });
        expect(span.attributes).toEqual({
            'gen_ai.operation.name': 'invoke_agent',
            'gen_ai.provider.name': 'anthropic',
            'gen_ai.agent.id': 'agent_1',
            'gen_ai.conversation.id': 'run_1',
        });
    });

    it('a call to a model, with what it spent', () => {
        startModelCallSpan({ runId: 'run_1', provider: 'anthropic', model: 'claude-sonnet-5-5' }).end({ tokensIn: 120, tokensOut: 7 });
        const span = only();
        expect(span.name).toBe('chat claude-sonnet-5-5');
        expect(span.kind).toBe(SpanKind.CLIENT);
        expect(span.status).toEqual({ code: SpanStatusCode.OK });
        expect(span.attributes).toEqual({
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'anthropic',
            'gen_ai.request.model': 'claude-sonnet-5-5',
            'gen_ai.conversation.id': 'run_1',
            'gen_ai.usage.input_tokens': 120,
            'gen_ai.usage.output_tokens': 7,
        });
    });

    it('a call of a tool', () => {
        startToolCallSpan({ runId: 'run_1', tool: 'mcp__conn1__list_alerts' }).end();
        const span = only();
        expect(span.name).toBe('execute_tool mcp__conn1__list_alerts');
        expect(span.kind).toBe(SpanKind.INTERNAL);
        expect(span.attributes).toEqual({
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': 'mcp__conn1__list_alerts',
            'gen_ai.conversation.id': 'run_1',
        });
    });

    it('a fact that is not known is left out, not written as empty', () => {
        startAgentSpan({ runId: null, agentId: undefined }).end({ tokensIn: Number.NaN, tokensOut: -1 });
        expect(only().attributes).toEqual({ 'gen_ai.operation.name': 'invoke_agent' });
    });

    it('Flue\'s spans carry its own attributes beside the convention\'s, on its own tracer', () => {
        const flue: FlueSpanFacts = {
            tracer: trace.getTracer('inflect.agentic.flue'),
            attributes: { 'flue.operation': 'tool', 'flue.tool': 'list_risks', 'flue.tool_call_id': 'tool:1:a' },
        };
        startToolCallSpan({ runId: 'run_1', tool: 'list_risks' }, flue).end();
        startFlueSpan('flue.task', { ...flue, attributes: { 'flue.operation': 'task', 'flue.task_id': 'task_1' } }).end();
        const [tool, task] = spans.all();
        expect(tool.instrumentationScope.name).toBe('inflect.agentic.flue');
        expect(tool.attributes).toEqual({
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.tool.name': 'list_risks',
            'gen_ai.conversation.id': 'run_1',
            'flue.operation': 'tool',
            'flue.tool': 'list_risks',
            'flue.tool_call_id': 'tool:1:a',
        });
        // A kind of work the convention has no word for claims none of its names.
        expect(task.attributes).toEqual({ 'flue.operation': 'task', 'flue.task_id': 'task_1' });
    });
});

describe('no words get into a span', () => {
    it('an error leaves its class: no message, no stack, no event, no status text', () => {
        class LedgerRefusal extends Error {
            override readonly name = 'LedgerRefusal';
        }
        const error = new LedgerRefusal(WORDS);
        startToolCallSpan({ tool: 'list_risks' }).fail(error);
        const span = only();
        expect(span.attributes['error.type']).toBe('LedgerRefusal');
        expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
        expect(span.events).toEqual([]);
        expect(spans.said()).not.toContain('Velmora');
        expect(spans.said()).not.toContain('gen-ai-spans.test');
    });

    it('a class is named by the error, then by its constructor, and never by a sentence', () => {
        class RateLimitError extends Error {}
        const named = (name: string) => Object.assign(new Error('x'), { name });
        expect(errorClassOf(new RateLimitError('x'))).toBe('RateLimitError');
        expect(errorClassOf(new TypeError('x'))).toBe('TypeError');
        expect(errorClassOf(new DOMException(WORDS, 'AbortError'))).toBe('AbortError');
        expect(errorClassOf(new Error(WORDS))).toBe('Error');
        expect(errorClassOf(named(WORDS))).toBe('Error');
        // What a minifier leaves of a class name says nothing, so it is not said.
        expect(errorClassOf(named('t'))).toBe('Error');
        expect(errorClassOf(WORDS)).toBe('_OTHER');
        // Something thrown that is no error may call itself anything.
        expect(errorClassOf({ name: 'Velmora' })).toBe('_OTHER');
        expect(errorClassOf(undefined)).toBe('_OTHER');
    });

    it('a sentence or an address handed over as a name or an id is left out, of the span\'s name too', () => {
        startAgentSpan({ runId: WORDS, agentId: 'ana@velmora.example' }).end();
        startModelCallSpan({ model: WORDS }).end();
        startToolCallSpan({ tool: WORDS }).end();
        startFlueSpan('flue.task', { tracer: trace.getTracer('t'), attributes: { 'flue.task_id': WORDS } }).end();
        expect(spans.all().map((s) => s.name)).toEqual(['invoke_agent', 'chat', 'execute_tool', 'flue.task']);
        expect(spans.said()).not.toMatch(/velmora/i);
        // Control: the same call with an id does carry it, so the search can find one.
        startAgentSpan({ runId: 'velmora-run' }).end();
        expect(spans.said()).toContain('velmora-run');
    });
});

describe('how a span ends', () => {
    it('stopped work is neither good nor failed, and keeps what it spent', () => {
        startModelCallSpan({ model: 'm' }).stop({ tokensIn: 3, tokensOut: 1 });
        const span = only();
        expect(span.status).toEqual({ code: SpanStatusCode.UNSET });
        expect(span.attributes).not.toHaveProperty('error.type');
        expect(span.attributes['gen_ai.usage.input_tokens']).toBe(3);
    });

    it('ends once: what comes first counts', () => {
        const span = startModelCallSpan({ model: 'm' });
        span.fail(new TypeError('x'));
        span.end({ tokensIn: 9 });
        span.stop();
        expect(only().attributes['error.type']).toBe('TypeError');
        expect(only().attributes).not.toHaveProperty('gen_ai.usage.input_tokens');
    });

    it.each([
        ['COMPLETED', 'DONE'],
        ['AWAITING_APPROVAL', 'DONE'],
        ['ABORTED', 'STOPPED'],
        ['PAUSED', 'STOPPED'],
        ['RUNNING', 'STOPPED'],
        ['FAILED', 'FAILED'],
        ['EMPTY_CATALOGUE', 'FAILED'],
    ])('a run left %s ended as %s', (status, ending) => {
        expect(endingOfRun({ status })).toBe(ending);
    });
});

describe('inSpan', () => {
    it('makes the span the parent of every span opened in the work, across awaits', async () => {
        await inSpan(startAgentSpan({ runId: 'run_1' }), async () => {
            await inSpan(startModelCallSpan({ model: 'm' }), async () => undefined);
            await inSpan(startToolCallSpan({ tool: 'delegate' }), async () => {
                await inSpan(startAgentSpan({ runId: 'run_1' }), async () => {
                    await inSpan(startModelCallSpan({ model: 'm' }), async () => undefined);
                });
            });
        });
        expect(spans.shape()).toEqual([
            ['invoke_agent', ['chat m', ['execute_tool delegate', [['invoke_agent', ['chat m']]]]]],
        ]);
    });

    it('hands back the work\'s own promise, and ends the span by what it settled as', async () => {
        const reply = Promise.resolve({ usage: { tokensIn: 4, tokensOut: 2 }, ok: false });
        const given = inSpan(startModelCallSpan({ model: 'm' }), () => reply, {
            tokens: (r) => r.usage,
            ending: (r) => (r.ok ? 'DONE' : 'FAILED'),
        });
        expect(given).toBe(reply);
        await given;
        expect(only().attributes).toMatchObject({ 'error.type': '_OTHER', 'gen_ai.usage.output_tokens': 2 });
    });

    it('a rejection reaches the caller as it was, and is a stop when the run had been stopped', async () => {
        const boom = new TypeError(WORDS);
        const failing = async () => Promise.reject(boom);
        await expect(inSpan(startToolCallSpan({ tool: 'a' }), failing)).rejects.toBe(boom);
        await expect(inSpan(startToolCallSpan({ tool: 'b' }), failing, { stopped: () => true })).rejects.toBe(boom);
        const [failed, stopped] = spans.all();
        expect(failed.attributes['error.type']).toBe('TypeError');
        expect(stopped.status.code).toBe(SpanStatusCode.UNSET);
        expect(spans.said()).not.toContain('Velmora');
    });

    it('work that throws before it gives a promise ends its span too', () => {
        const boom = new RangeError('x');
        expect(() =>
            inSpan(startToolCallSpan({ tool: 'a' }), (): Promise<void> => {
                throw boom;
            }),
        ).toThrow(boom);
        expect(only().attributes['error.type']).toBe('RangeError');
    });
});

describe('a span that fails never changes the work', () => {
    const work = jest.fn(async () => 'the answer');
    beforeEach(() => work.mockClear());
    const broken = (): never => {
        throw new Error('the tracing library broke');
    };

    it.each<[string, () => void]>([
        ['no span can be opened', () => void jest.spyOn(trace, 'getTracer').mockReturnValue({ startSpan: broken } as unknown as Tracer)],
        ['the context cannot be set', () => void jest.spyOn(context, 'with').mockImplementation(broken)],
        ['the context cannot be read', () => void jest.spyOn(context, 'active').mockImplementation(broken)],
        [
            'the span refuses everything asked of it',
            () =>
                void jest.spyOn(trace, 'getTracer').mockReturnValue({
                    startSpan: () => ({ setAttribute: broken, setAttributes: broken, setStatus: broken, end: broken }),
                } as unknown as Tracer),
        ],
    ])('%s: the work is done once and its answer comes back', async (_what, breakIt) => {
        breakIt();
        await expect(inSpan(startAgentSpan({ runId: 'r' }), work, { tokens: broken, ending: broken })).resolves.toBe('the answer');
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('work that throws while the context is broken throws its own error, once', async () => {
        jest.spyOn(context, 'with').mockImplementation(broken);
        const failing = jest.fn(async () => Promise.reject(new TypeError('its own')));
        await expect(inSpan(startAgentSpan({}), failing)).rejects.toThrow('its own');
        expect(failing).toHaveBeenCalledTimes(1);
    });

    it('with no provider registered nothing is recorded and the work is done', async () => {
        trace.disable();
        await expect(inSpan(startAgentSpan({ runId: 'r' }), work)).resolves.toBe('the answer');
        expect(spans.all()).toEqual([]);
    });
});

/**
 * A turn of the in-app assistant is one trace (6.6d): the turn, and under it one
 * span for each call to the model and for each call of a tool, with none of the
 * words that went back and forth. The loop is the real one, the model and the
 * tools are scripted, and the spans are OpenTelemetry's own, kept in memory.
 */
import { SpanStatusCode } from '@opentelemetry/api';

import {
    DEFAULT_LOOP_BOUNDS,
    runAssistantLoop,
    type AssistantTurnProvider,
    type LoopTool,
    type ProviderTurn,
    type RunLoopOptions,
} from '@/app-layer/ai/assistant/tool-loop';

import { SpansInMemory } from '../../helpers/spans-in-memory';

const spans = new SpansInMemory();
beforeEach(() => spans.start());
afterEach(() => {
    const leftOpen = spans.leftOpen();
    spans.stop();
    expect(leftOpen).toEqual([]);
});

const WORD = 'Velmora';
const MODEL = 'claude-sonnet-5-5';
const CHAT = `chat ${MODEL}`;

const says = (text: string): ProviderTurn => ({ text, toolCalls: [], stopReason: 'end', usage: { tokensIn: 30, tokensOut: 4 } });
const asks = (name: string): ProviderTurn => ({
    text: null,
    toolCalls: [{ id: 'call_1', name, args: { query: WORD } }],
    stopReason: 'tool_use',
    usage: { tokensIn: 20, tokensOut: 3 },
});
const scripted = (...turns: ProviderTurn[]): AssistantTurnProvider => ({ complete: async () => turns.shift() ?? says('done') });
/** A model that answers nothing until its signal is cut. */
const silent: AssistantTurnProvider = {
    complete: ({ signal }) =>
        new Promise((_resolve, reject) => {
            const cut = () => reject(new DOMException(`${WORD} was cut`, 'AbortError'));
            if (signal?.aborted) cut();
            else signal?.addEventListener('abort', cut, { once: true });
        }),
};
const tool = (run: LoopTool['run']): LoopTool => ({ name: 'list_risks', description: `Lists what ${WORD} holds.`, jsonSchema: {}, run });

const turn = (over: Partial<RunLoopOptions>) =>
    runAssistantLoop({
        provider: scripted(),
        specifier: `inflect-external/${MODEL}`,
        system: `You help ${WORD}.`,
        question: `What does ${WORD} owe?`,
        tools: [tool(async () => `${WORD} owes nothing.`)],
        ...over,
    });

describe('a turn of the assistant is one trace', () => {
    it('its model calls and its tool call are the spans under it, in order, with the tokens and no words', async () => {
        const result = await turn({ provider: scripted(asks('list_risks'), says(`${WORD} owes nothing.`)) });
        expect(result.outcome).toBe('answered');
        expect(spans.shape()).toEqual([['invoke_agent', [CHAT, 'execute_tool list_risks', CHAT]]]);
        // No registered agent and no run: the span claims neither.
        expect(spans.of('invoke_agent')[0].attributes).toEqual({ 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.provider.name': 'anthropic' });
        const chat = { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'anthropic', 'gen_ai.request.model': MODEL };
        expect(spans.of('chat').map((s) => s.attributes)).toEqual([
            { ...chat, 'gen_ai.usage.input_tokens': 20, 'gen_ai.usage.output_tokens': 3 },
            { ...chat, 'gen_ai.usage.input_tokens': 30, 'gen_ai.usage.output_tokens': 4 },
        ]);
        expect(spans.all().map((s) => s.status.code)).toEqual(Array(4).fill(SpanStatusCode.OK));
        expect(result.text).toContain(WORD);
        expect(spans.said()).not.toContain(WORD);
    });

    it('a tool that fails says its error\'s class; the turn goes on', async () => {
        class ForbiddenError extends Error {}
        const refuses = tool(async () => {
            throw new ForbiddenError(`no access to ${WORD}`);
        });
        expect((await turn({ provider: scripted(asks('list_risks')), tools: [refuses] })).outcome).toBe('answered');
        const [call] = spans.of('execute_tool');
        expect(call.status).toEqual({ code: SpanStatusCode.ERROR });
        expect(call.attributes['error.type']).toBe('ForbiddenError');
        expect(spans.of('invoke_agent')[0].status.code).toBe(SpanStatusCode.OK);
        expect(spans.said()).not.toContain(WORD);
    });

    it('a tool the model made up is no call of ours: its name is the model\'s text and is in no span', async () => {
        const result = await turn({ provider: scripted(asks(`${WORD}_secrets`)) });
        expect(result.calls.map((c) => c.name)).toEqual([`${WORD}_secrets`]);
        expect(spans.of('execute_tool')).toEqual([]);
        expect(spans.said()).not.toContain(WORD);
    });

    it('a model that fails says its error\'s class, and the turn that ended for it is failed', async () => {
        const down: AssistantTurnProvider = {
            complete: async () => {
                throw new TypeError(`fetch failed for ${WORD}`);
            },
        };
        expect((await turn({ provider: down })).outcome).toBe('halted-provider-unavailable');
        expect(spans.of('chat')[0].attributes['error.type']).toBe('TypeError');
        expect(spans.of('invoke_agent')[0].status).toEqual({ code: SpanStatusCode.ERROR });
        expect(spans.said()).not.toContain(WORD);
    });

    it.each<[string, () => Partial<RunLoopOptions>, string]>([
        ['its own time ran out', () => ({ bounds: { ...DEFAULT_LOOP_BOUNDS, wallClockMs: 20 } }), 'halted-wall-clock'],
        [
            'the person went away',
            () => {
                const gone = new AbortController();
                setImmediate(() => gone.abort());
                return { signal: gone.signal };
            },
            'halted-provider-unavailable',
        ],
    ])('a call to the model cut off because %s ends its span as stopped', async (_why, over, outcome) => {
        expect((await turn({ provider: silent, ...over() })).outcome).toBe(outcome);
        const [call] = spans.of('chat');
        expect(call.status).toEqual({ code: SpanStatusCode.UNSET });
        expect(call.attributes).not.toHaveProperty('error.type');
        expect(spans.said()).not.toContain(WORD);
    });

    it('a turn the stop switch halts ends as stopped, and nothing was asked of the model', async () => {
        expect((await turn({ stopped: async () => true })).outcome).toBe('halted-agents-stopped');
        expect(spans.shape()).toEqual(['invoke_agent']);
        expect(spans.of('invoke_agent')[0].status).toEqual({ code: SpanStatusCode.UNSET });
    });
});

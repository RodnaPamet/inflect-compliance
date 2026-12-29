/**
 * The NIS2 external evaluator's streamed read at its edges: a caller's abort
 * becoming TIMEOUT, an error answer with no body, an answer past the size cap,
 * a final event with no trailing blank line, and events that are comments,
 * not JSON, or missing their usual fields. The Anthropic API is a fetch double.
 */
import { AnthropicNis2Evaluator, NIS2_EVALUATION_MODEL } from '@/app-layer/ai/nis2-external-evaluation/anthropic-evaluator';

const PROMPT = { system: 'sys', user: 'user' };
const ANSWER = {
    answers: [
        { questionId: 'q-01', verdict: 'MET', rationale: 'r', gap: '', remediation: [], citations: [] },
    ],
};

function streamOfText(text: string): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        },
    });
}

const frame = (e: object) => `data: ${JSON.stringify(e)}\n\n`;

function fetchWith(body: string | null, status = 200) {
    return (async () => new Response(body === null ? null : streamOfText(body), { status })) as unknown as typeof fetch;
}

describe('AnthropicNis2Evaluator stream edges', () => {
    it('reports an aborted call as TIMEOUT and stops listening to the caller signal', async () => {
        const caller = new AbortController();
        const remove = jest.spyOn(caller.signal, 'removeEventListener');
        const impl = (async (_url: string, init: RequestInit) => {
            caller.abort();
            expect(init.signal?.aborted).toBe(true);
            throw new DOMException('aborted', 'AbortError');
        }) as unknown as typeof fetch;
        const result = await new AnthropicNis2Evaluator('sk', null, impl).evaluateDomain(PROMPT, caller.signal);
        expect(result).toEqual({ ok: false, reason: 'MODEL_FAILED', detail: 'TIMEOUT', model: null, tokensIn: 0, tokensOut: 0 });
        expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    });

    it('reports an error answer with no body by its status', async () => {
        const result = await new AnthropicNis2Evaluator('sk', null, fetchWith(null, 503)).evaluateDomain(PROMPT);
        expect(result).toMatchObject({ ok: false, reason: 'MODEL_FAILED', detail: 'HTTP_503' });
    });

    it('stops reading an answer past the size cap and refuses it', async () => {
        const big = 'x'.repeat(400_001);
        const body =
            frame({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }) +
            frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: big } }) +
            frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } });
        const result = await new AnthropicNis2Evaluator('sk', null, fetchWith(body)).evaluateDomain(PROMPT);
        // Paid for as far as it was written: an estimate, held to what the call may write.
        expect(result).toMatchObject({ ok: false, reason: 'MODEL_FAILED', detail: 'ANSWER_TOO_LARGE', tokensOut: 32_000 });
    });

    it('ignores comments, non-JSON and malformed events, reads a last event with no blank line, and defaults the model', async () => {
        const body =
            ': keep-alive\n\n' +
            'data: {not json\n\n' +
            frame({ type: 'message_start', message: {} }) +
            frame({ type: 'message_start' }) +
            frame({ type: 'content_block_start', content_block: { type: 'text' } }) +
            frame({ type: 'content_block_start', index: 4 }) +
            frame({ type: 'content_block_start', index: 5, content_block: { type: 'fallback' } }) +
            frame({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }) +
            frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ignored' } }) +
            frame({ type: 'content_block_delta', index: 1 }) +
            frame({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: JSON.stringify(ANSWER) } }) +
            frame({ type: 'message_delta' }) +
            frame({ type: 'ping' }) +
            `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 'many' } })}`;
        const result = await new AnthropicNis2Evaluator('sk', null, fetchWith(body)).evaluateDomain(PROMPT);
        expect(result).toEqual({
            ok: true,
            answers: ANSWER.answers,
            model: NIS2_EVALUATION_MODEL,
            tokensIn: 0,
            // Its own count cannot be read, so what came is counted.
            tokensOut: Math.ceil(`ignored${JSON.stringify(ANSWER)}`.length / 2),
        });
    });

    it('reports an error event with no type as STREAM_ERROR', async () => {
        const body = frame({ type: 'error', error: {} });
        const result = await new AnthropicNis2Evaluator('sk', null, fetchWith(body)).evaluateDomain(PROMPT);
        expect(result).toMatchObject({ ok: false, reason: 'MODEL_FAILED', detail: 'STREAM_ERROR' });
    });

    it('reads JSON wrapped in prose', async () => {
        const body =
            frame({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }) +
            frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `Here: ${JSON.stringify(ANSWER)} done` } });
        const result = await new AnthropicNis2Evaluator('sk', null, fetchWith(body)).evaluateDomain(PROMPT);
        expect(result).toMatchObject({ ok: true, answers: ANSWER.answers });
    });
});

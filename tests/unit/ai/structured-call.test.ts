/**
 * The one streamed call with a fixed answer (`ai/structured-call`), where the
 * NIS2 evaluator's own suites do not reach: what is sent to a model that takes
 * less than all of it, and a stop reason that makes a readable answer unusable.
 */
import { z } from 'zod';

import { structuredCall } from '@/app-layer/ai/structured-call';

import { answerStream, scriptedModel, type SentToTheModel } from '../../helpers/module-question-fixture';

const call = (model: string, over: Partial<Parameters<typeof structuredCall>[0]> = {}) =>
    structuredCall({
        apiKey: 'sk-test',
        workspaceId: null,
        model,
        effort: 'medium',
        maxTokens: 1_000,
        timeoutMs: 5_000,
        maxAnswerChars: 100,
        system: 'S',
        user: 'U',
        jsonSchema: { type: 'object' },
        answer: z.object({ said: z.string() }).strict(),
        ...over,
    });

let model: ReturnType<typeof scriptedModel>;
let answer: string | Response = '{"said":"yes"}';
beforeEach(() => {
    answer = '{"said":"yes"}';
    model = scriptedModel(() => answer);
});
afterEach(() => model.restore());

it('sends the text, the shape, the effort and the refusal fallback, and reads the answer and its cost', async () => {
    expect(await call('claude-sonnet-5-5')).toEqual({ ok: true, answer: { said: 'yes' }, model: 'claude-sonnet-5-5-20260901', tokensIn: 1000, tokensOut: 80 });
    const [{ headers, body }] = model.sent as [SentToTheModel];
    expect(body).toEqual({
        model: 'claude-sonnet-5-5',
        max_tokens: 1_000,
        stream: true,
        system: 'S',
        messages: [{ role: 'user', content: 'U' }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: { type: 'object' } } },
        fallbacks: 'default',
    });
    expect(headers).toMatchObject({ 'x-api-key': 'sk-test', 'anthropic-beta': 'server-side-fallback-2026-07-01' });
    expect(headers).not.toHaveProperty('anthropic-workspace-id');
});

it('leaves out what a model does not take: no row for a model is the request every model takes', async () => {
    await call('claude-haiku-5-5', { workspaceId: 'wrkspc_1' });
    await call('a-model-nobody-knows');
    const [haiku, unknown] = model.sent as [SentToTheModel, SentToTheModel];
    expect(haiku.body.output_config).toHaveProperty('effort', 'medium');
    expect(haiku.headers).toHaveProperty('anthropic-workspace-id', 'wrkspc_1');
    expect(unknown.body.output_config).toEqual({ format: { type: 'json_schema', schema: { type: 'object' } } });
    for (const { headers, body } of [haiku, unknown]) {
        expect(body).not.toHaveProperty('fallbacks');
        expect(headers).not.toHaveProperty('anthropic-beta');
    }
});

it.each([
    ['schema_enforcement_failed', 'SCHEMA_NOT_ENFORCED', 'MODEL_FAILED'],
    ['max_tokens', 'MAX_TOKENS', 'MODEL_FAILED'],
    ['refusal', 'REFUSAL', 'MODEL_REFUSED'],
])('throws away an answer that stopped for %s, however well it reads', async (stop, detail, reason) => {
    answer = new Response(answerStream('{"said":"yes"}', { stop }), { status: 200 });
    expect(await call('claude-sonnet-5-5')).toMatchObject({ ok: false, reason, detail, tokensIn: 1000, tokensOut: 80 });
});

/** A stream whose answer has begun: 1,000 tokens read, then 40 characters of thinking and `pieces` of 60. */
function begun(pieces: number, then: (c: ReadableStreamDefaultController<Uint8Array>) => void) {
    const start = answerStream('').split('\n\n')[0]!;
    const delta = (index: number, d: object) => `data: ${JSON.stringify({ type: 'content_block_delta', index, delta: d })}`;
    const events = [
        start,
        delta(0, { type: 'thinking_delta', thinking: 't'.repeat(40) }),
        `data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text' } })}`,
        ...Array.from({ length: pieces }, () => delta(1, { type: 'text_delta', text: 'слово '.repeat(10) })),
    ];
    const body = new ReadableStream<Uint8Array>({
        start(c) {
            for (const e of events) c.enqueue(new TextEncoder().encode(`${e}\n\n`));
            then(c);
        },
    });
    return new Response(body, { status: 200 });
}

/** The provider says what an answer cost at its end, and one cut off before that is paid for all the same. */
describe('an answer that was cut off counts what had come of it, upwards', () => {
    const own = { error: null as null | ((err: Error) => void) };
    const hangs = (pieces: number) => begun(pieces, (c) => { own.error = (err) => c.error(err); });
    /** The provider's side of an abort: the body fails as `fetch` makes it fail. */
    const abortable = (response: Response) => (async (_url: unknown, init: RequestInit) => {
        init.signal!.addEventListener('abort', () => own.error!(new DOMException('aborted', 'AbortError')));
        return response;
    }) as unknown as typeof fetch;

    it('when its time is over', async () => {
        expect(await call('claude-sonnet-5-5', { timeoutMs: 100, fetchImpl: abortable(hangs(1)) })).toMatchObject({ ok: false, detail: 'TIMEOUT', tokensIn: 1000, tokensOut: 50 });
    });

    it('when the caller gave up', async () => {
        const left = new AbortController();
        setTimeout(() => left.abort(), 100);
        expect(await call('claude-sonnet-5-5', { signal: left.signal, fetchImpl: abortable(hangs(1)) })).toMatchObject({ ok: false, tokensIn: 1000, tokensOut: 50 });
    });

    it.each([
        ['the connection broke', () => begun(1, (c) => setTimeout(() => c.error(new TypeError('terminated')), 20)), 'NETWORK_ERROR', 50],
        ['the stream ended with no last word', () => begun(1, (c) => c.close()), 'UNPARSEABLE', 50],
        ['the provider failed half way', () => begun(1, (c) => { c.enqueue(new TextEncoder().encode('data: {"type":"error","error":{"type":"overloaded_error"}}\n\n')); c.close(); }), 'STREAM_OVERLOADED_ERROR', 50],
        ['it was longer than is read', () => begun(5, () => undefined), 'ANSWER_TOO_LARGE', 80],
    ])('when %s', async (_why, response, detail, tokensOut) => {
        answer = response();
        expect(await call('claude-sonnet-5-5')).toMatchObject({ ok: false, detail, model: 'claude-sonnet-5-5-20260901', tokensIn: 1000, tokensOut });
    });

    it('never above what the call could write', async () => {
        answer = begun(100, (c) => c.close());
        expect(await call('claude-sonnet-5-5', { maxAnswerChars: 100_000 })).toMatchObject({ ok: false, tokensOut: 1_000 });
    });
});

it('names a failure by a code, with nothing of the answer', async () => {
    answer = '{"said":"yes","and":"SECRET"}';
    const wrong = await call('claude-sonnet-5-5');
    expect(wrong).toMatchObject({ ok: false, detail: 'WRONG_SHAPE' });
    expect(JSON.stringify(wrong)).not.toContain('SECRET');
    answer = 'SECRET '.repeat(100);
    expect(await call('claude-sonnet-5-5')).toMatchObject({ ok: false, detail: 'ANSWER_TOO_LARGE' });
    answer = new Response('no', { status: 529 });
    expect(await call('claude-sonnet-5-5')).toMatchObject({ ok: false, detail: 'HTTP_529', model: null, tokensIn: 0 });
});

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

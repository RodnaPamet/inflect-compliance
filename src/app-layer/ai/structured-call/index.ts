/**
 * ONE QUESTION TO THE MODEL, ONE ANSWER IN A FIXED SHAPE: a streamed Messages
 * call to the Claude API with structured output.
 *
 * EXTERNAL provider. Its callers are the NIS2 external assessment
 * (`ai/nis2-external-evaluation`, #6288) and the modules' one door
 * (`usecases/module-answers.ts`, step 7.9). It asks no permission and knows no
 * workspace: consent, residency, budget, the guards and the decision log are
 * its caller's, and each caller makes them before it comes here.
 *
 * Why streamed: an answer with adaptive thinking can take minutes before its
 * first byte, past undici's default five-minute headers timeout for a
 * non-streamed response. A stream's headers arrive at once.
 *
 * What is sent: the system text, one user message, the JSON schema the answer
 * must have, and what `modelCapabilitiesFor` says the model accepts of effort
 * and server-side refusal fallback. With fallback a policy decline is retried
 * on the fallback model inside the same call, and the answer names the model
 * that served it. No sampling parameter is ever sent.
 *
 * What is never logged: the prompt, or the model's text. A failure is a short
 * code (`HTTP_429`, `TIMEOUT`, `UNPARSEABLE`).
 *
 * What it says it cost: the provider's own count, which comes with the end of
 * the answer. One cut off before that (the time, the connection, its length, a
 * caller that gave up) was paid for as far as it was written, so what had come
 * of it is counted by an estimate that errs upwards.
 *
 * @module app-layer/ai/structured-call
 */
import type { z } from 'zod';
import { extractJsonObject } from '@/app-layer/ai/risk-assessment/anthropic-provider';
import { modelCapabilitiesFor } from '@/lib/agentic/tool-runner/model-capabilities';
import { generousTokensOf } from '@/lib/agentic/workflow-types';
import { anthropicWorkspaceHeaders } from '@/lib/ai/anthropic-workspace';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface StructuredCallRequest<T> {
    readonly apiKey: string;
    /** `ANTHROPIC_WORKSPACE_ID`, for a key that belongs to an organisation. */
    readonly workspaceId: string | null;
    readonly model: string;
    readonly effort: 'low' | 'medium' | 'high';
    /** Thinking and the answer together. */
    readonly maxTokens: number;
    /** The whole call, first byte to last. */
    readonly timeoutMs: number;
    /** The answer's text is cut off here: a longer one is not this question's. */
    readonly maxAnswerChars: number;
    readonly system: string;
    readonly user: string;
    /** The shape as the provider enforces it. */
    readonly jsonSchema: Record<string, unknown>;
    /** The shape as this code checks it again. */
    readonly answer: z.ZodType<T>;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
}

export interface StructuredCallUse {
    readonly tokensIn: number;
    readonly tokensOut: number;
}

export type StructuredCallResult<T> =
    | ({ readonly ok: true; readonly answer: T; readonly model: string } & StructuredCallUse)
    | ({
          readonly ok: false;
          readonly reason: 'MODEL_FAILED' | 'MODEL_REFUSED';
          readonly detail: string;
          /** The model that served what there was, when one had answered. */
          readonly model: string | null;
      } & StructuredCallUse);

interface StreamState {
    text: string;
    model: string | null;
    tokensIn: number;
    /** The provider's count; null until it has said one. */
    tokensOut: number | null;
    /** The characters of all it wrote so far, its thinking too: that is charged as the answer is. */
    received: number;
    stopReason: string | null;
    error: string | null;
}

/** Stop reasons that make what was written unusable, and the code each becomes. */
const UNUSABLE_STOP: Readonly<Record<string, string>> = {
    max_tokens: 'MAX_TOKENS',
    // The provider gave up holding the answer to the schema. Its text must be
    // thrown away even where it happens to parse.
    schema_enforcement_failed: 'SCHEMA_NOT_ENFORCED',
};

export async function structuredCall<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>> {
    const state: StreamState = { text: '', model: null, tokensIn: 0, tokensOut: null, received: 0, stopReason: null, error: null };
    const used = (): StructuredCallUse => ({
        tokensIn: state.tokensIn,
        tokensOut: state.tokensOut ?? Math.min(request.maxTokens, generousTokensOf(state.received)),
    });
    const failed = (reason: 'MODEL_FAILED' | 'MODEL_REFUSED', detail: string): StructuredCallResult<T> => ({
        ok: false,
        reason,
        detail,
        model: state.model,
        ...used(),
    });
    const accepts = modelCapabilitiesFor(request.model);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const onAbort = () => controller.abort();
    request.signal?.addEventListener('abort', onAbort, { once: true });
    try {
        const response = await (request.fetchImpl ?? fetch)(ANTHROPIC_API_URL, {
            method: 'POST',
            headers: {
                'x-api-key': request.apiKey,
                'anthropic-version': ANTHROPIC_VERSION,
                ...(accepts.fallbacks ? { 'anthropic-beta': FALLBACK_BETA } : {}),
                'content-type': 'application/json',
                accept: 'text/event-stream',
                ...anthropicWorkspaceHeaders(request.workspaceId),
            },
            body: JSON.stringify({
                model: request.model,
                max_tokens: request.maxTokens,
                stream: true,
                system: request.system,
                messages: [{ role: 'user', content: request.user }],
                output_config: {
                    ...(accepts.effort ? { effort: request.effort } : {}),
                    format: { type: 'json_schema', schema: request.jsonSchema },
                },
                ...(accepts.fallbacks ? { fallbacks: 'default' } : {}),
            }),
            signal: controller.signal,
        });
        if (!response.ok || !response.body) {
            await response.body?.cancel().catch(() => undefined);
            return failed('MODEL_FAILED', `HTTP_${response.status}`);
        }
        await readStream(response.body, state, request.maxAnswerChars);
    } catch (err) {
        const aborted = controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        return failed('MODEL_FAILED', aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
    } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', onAbort);
    }

    if (state.error) return failed('MODEL_FAILED', state.error);
    if (state.stopReason === 'refusal') return failed('MODEL_REFUSED', 'REFUSAL');
    const unusable = state.stopReason === null ? undefined : UNUSABLE_STOP[state.stopReason];
    if (unusable) return failed('MODEL_FAILED', unusable);
    if (state.text.length > request.maxAnswerChars) return failed('MODEL_FAILED', 'ANSWER_TOO_LARGE');

    let parsed: unknown;
    try {
        parsed = JSON.parse(state.text);
    } catch {
        try {
            parsed = extractJsonObject(state.text);
        } catch {
            return failed('MODEL_FAILED', 'UNPARSEABLE');
        }
    }
    const answer = request.answer.safeParse(parsed);
    if (!answer.success) return failed('MODEL_FAILED', 'WRONG_SHAPE');
    return {
        ok: true,
        answer: answer.data,
        model: state.model ?? request.model,
        ...used(),
    };
}

/**
 * Read the server-sent events into `state`: the answer's text blocks (never
 * the thinking), the serving model, token usage and the stop reason. A
 * fallback block starts the answer again: what the declining model wrote
 * before it is not the answer.
 */
async function readStream(body: ReadableStream<Uint8Array>, state: StreamState, maxAnswerChars: number): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const textBlocks = new Set<number>();
    let buffer = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
            const raw = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            handleEvent(raw, state, textBlocks);
            if (state.text.length > maxAnswerChars) {
                await reader.cancel().catch(() => undefined);
                return;
            }
            boundary = buffer.indexOf('\n\n');
        }
    }
    if (buffer.trim()) handleEvent(buffer, state, textBlocks);
}

function handleEvent(raw: string, state: StreamState, textBlocks: Set<number>): void {
    const data = raw
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
    if (!data) return;
    let event: Record<string, unknown>;
    try {
        event = JSON.parse(data) as Record<string, unknown>;
    } catch {
        return;
    }
    switch (event.type) {
        case 'message_start': {
            const message = event.message as { model?: unknown; usage?: Record<string, unknown> } | undefined;
            if (typeof message?.model === 'string') state.model = message.model;
            state.tokensIn += inputTokens(message?.usage);
            break;
        }
        case 'content_block_start': {
            const block = event.content_block as { type?: unknown; to?: { model?: unknown } } | undefined;
            const index = typeof event.index === 'number' ? event.index : -1;
            if (block?.type === 'text') textBlocks.add(index);
            if (block?.type === 'fallback') {
                state.text = '';
                if (typeof block.to?.model === 'string') state.model = block.to.model;
            }
            break;
        }
        case 'content_block_delta': {
            const delta = event.delta as { type?: unknown; text?: unknown } | undefined;
            const index = typeof event.index === 'number' ? event.index : -1;
            for (const [name, piece] of Object.entries(delta ?? {})) if (name !== 'type' && typeof piece === 'string') state.received += piece.length;
            if (delta?.type === 'text_delta' && typeof delta.text === 'string' && textBlocks.has(index)) {
                state.text += delta.text;
            }
            break;
        }
        case 'message_delta': {
            const delta = event.delta as { stop_reason?: unknown } | undefined;
            if (typeof delta?.stop_reason === 'string') state.stopReason = delta.stop_reason;
            const usage = event.usage as Record<string, unknown> | undefined;
            if (typeof usage?.output_tokens === 'number') state.tokensOut = usage.output_tokens;
            break;
        }
        case 'error': {
            const error = event.error as { type?: unknown } | undefined;
            state.error = typeof error?.type === 'string' ? `STREAM_${error.type.toUpperCase()}` : 'STREAM_ERROR';
            break;
        }
        default:
            break;
    }
}

function inputTokens(usage: Record<string, unknown> | undefined): number {
    if (!usage) return 0;
    const n = (k: string) => (typeof usage[k] === 'number' ? (usage[k] as number) : 0);
    return n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens');
}

/**
 * The external-assessment evaluator on the Claude API (#6288): one streamed
 * Messages call per domain, Claude Opus 5.5 (owner decision, 2026-12-10).
 *
 * EXTERNAL provider. Constructed only by `getNis2Evaluator` (`index.ts`),
 * after its LOCAL_ONLY return, and only after the caller has checked the
 * workspace's business-data acknowledgement: a client's documents are
 * business data, and sending them out is a transfer (#3872).
 *
 * Why streamed: a domain answer with adaptive thinking at high effort can take
 * minutes before its first byte, past undici's default five-minute headers
 * timeout for a non-streamed response. A stream's headers arrive at once.
 *
 * What is sent: the system prompt, the domain's questions and the fenced
 * passages (`prompt.ts`), with structured output pinned to
 * `DOMAIN_ANSWER_JSON_SCHEMA`, and server-side refusal fallback on, so a
 * policy decline is retried on the fallback model inside the same call and
 * the answer names the model that served it.
 *
 * What is never logged: the prompt, the passages or the model's text. A
 * failure is reported as a short code (`HTTP_429`, `TIMEOUT`, `UNPARSEABLE`).
 *
 * @module app-layer/ai/nis2-external-evaluation/anthropic-evaluator
 */
import { anthropicWorkspaceHeaders } from '@/lib/ai/anthropic-workspace';
import { extractJsonObject } from '@/app-layer/ai/risk-assessment/anthropic-provider';
import {
    DOMAIN_ANSWER_JSON_SCHEMA,
    DomainAnswerSchema,
    type DomainEvaluation,
    type DomainPrompt,
    type Nis2Evaluator,
} from './types';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * The owner's choice (2026-12-10). A code constant, not configuration:
 * changing it changes what every client's assessment is judged by, so it is a
 * reviewed edit here.
 */
export const NIS2_EVALUATION_MODEL = 'claude-opus-5-5';
export const NIS2_EVALUATION_EFFORT = 'high';
/** Thinking and the answer together. A domain holds at most about 15 questions. */
export const NIS2_EVALUATION_MAX_TOKENS = 32_000;
/** One domain's whole call, first byte to last. */
export const NIS2_EVALUATION_TIMEOUT_MS = 15 * 60_000;
/** The answer's text is cut off here: a larger answer is not a domain's. */
const MAX_ANSWER_CHARS = 400_000;

interface StreamState {
    text: string;
    model: string | null;
    tokensIn: number;
    tokensOut: number;
    stopReason: string | null;
    error: string | null;
}

export class AnthropicNis2Evaluator implements Nis2Evaluator {
    readonly provider = 'anthropic' as const;
    readonly model = NIS2_EVALUATION_MODEL;

    constructor(
        private readonly apiKey: string,
        private readonly workspaceId: string | null,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async evaluateDomain(prompt: DomainPrompt, signal?: AbortSignal): Promise<DomainEvaluation> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), NIS2_EVALUATION_TIMEOUT_MS);
        const onAbort = () => controller.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        const state: StreamState = { text: '', model: null, tokensIn: 0, tokensOut: 0, stopReason: null, error: null };
        try {
            const response = await this.fetchImpl(ANTHROPIC_API_URL, {
                method: 'POST',
                headers: {
                    'x-api-key': this.apiKey,
                    'anthropic-version': ANTHROPIC_VERSION,
                    'anthropic-beta': FALLBACK_BETA,
                    'content-type': 'application/json',
                    accept: 'text/event-stream',
                    ...anthropicWorkspaceHeaders(this.workspaceId),
                },
                body: JSON.stringify({
                    model: NIS2_EVALUATION_MODEL,
                    max_tokens: NIS2_EVALUATION_MAX_TOKENS,
                    stream: true,
                    system: prompt.system,
                    messages: [{ role: 'user', content: prompt.user }],
                    output_config: {
                        effort: NIS2_EVALUATION_EFFORT,
                        format: { type: 'json_schema', schema: DOMAIN_ANSWER_JSON_SCHEMA },
                    },
                    fallbacks: 'default',
                }),
                signal: controller.signal,
            });
            if (!response.ok || !response.body) {
                await response.body?.cancel().catch(() => undefined);
                return this.failed('MODEL_FAILED', `HTTP_${response.status}`, state);
            }
            await readStream(response.body, state);
        } catch (err) {
            const aborted = controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
            return this.failed('MODEL_FAILED', aborted ? 'TIMEOUT' : 'NETWORK_ERROR', state);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }

        if (state.error) return this.failed('MODEL_FAILED', state.error, state);
        if (state.stopReason === 'refusal') return this.failed('MODEL_REFUSED', 'REFUSAL', state);
        if (state.stopReason === 'max_tokens') return this.failed('MODEL_FAILED', 'MAX_TOKENS', state);
        if (state.text.length > MAX_ANSWER_CHARS) return this.failed('MODEL_FAILED', 'ANSWER_TOO_LARGE', state);

        let parsed: unknown;
        try {
            parsed = JSON.parse(state.text);
        } catch {
            try {
                parsed = extractJsonObject(state.text);
            } catch {
                return this.failed('MODEL_FAILED', 'UNPARSEABLE', state);
            }
        }
        const answer = DomainAnswerSchema.safeParse(parsed);
        if (!answer.success) return this.failed('MODEL_FAILED', 'WRONG_SHAPE', state);
        return {
            ok: true,
            answers: answer.data.answers,
            model: state.model ?? NIS2_EVALUATION_MODEL,
            tokensIn: state.tokensIn,
            tokensOut: state.tokensOut,
        };
    }

    private failed(
        reason: 'MODEL_FAILED' | 'MODEL_REFUSED',
        detail: string,
        state: StreamState,
    ): DomainEvaluation {
        return { ok: false, reason, detail, model: state.model, tokensIn: state.tokensIn, tokensOut: state.tokensOut };
    }
}

/**
 * Read the server-sent events into `state`: the answer's text blocks (never
 * the thinking), the serving model, token usage and the stop reason. A
 * fallback block starts the answer again: what the declining model wrote
 * before it is not the answer.
 */
export async function readStream(body: ReadableStream<Uint8Array>, state: StreamState): Promise<void> {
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
            if (state.text.length > MAX_ANSWER_CHARS) {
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

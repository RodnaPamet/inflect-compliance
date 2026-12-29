/**
 * The external-assessment evaluator on the Claude API (#6288): one streamed
 * Messages call per domain, Claude Opus 5.5 (owner decision, 2026-12-10).
 *
 * EXTERNAL provider. Constructed only by `getNis2Evaluator` (`index.ts`),
 * after its LOCAL_ONLY return, and only after the caller has checked the
 * workspace's business-data acknowledgement: a client's documents are
 * business data, and sending them out is a transfer (#3872).
 *
 * The call itself, why it is streamed, its refusal fallback and what it never
 * logs are `ai/structured-call`'s. What is sent from here: the system prompt,
 * the domain's questions and the fenced passages (`prompt.ts`), with the answer
 * held to `DOMAIN_ANSWER_JSON_SCHEMA`.
 *
 * @module app-layer/ai/nis2-external-evaluation/anthropic-evaluator
 */
import { structuredCall } from '@/app-layer/ai/structured-call';
import {
    DOMAIN_ANSWER_JSON_SCHEMA,
    DomainAnswerSchema,
    type DomainEvaluation,
    type DomainPrompt,
    type Nis2Evaluator,
} from './types';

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

export class AnthropicNis2Evaluator implements Nis2Evaluator {
    readonly provider = 'anthropic' as const;
    readonly model = NIS2_EVALUATION_MODEL;

    constructor(
        private readonly apiKey: string,
        private readonly workspaceId: string | null,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    async evaluateDomain(prompt: DomainPrompt, signal?: AbortSignal): Promise<DomainEvaluation> {
        const result = await structuredCall({
            apiKey: this.apiKey,
            workspaceId: this.workspaceId,
            fetchImpl: this.fetchImpl,
            model: NIS2_EVALUATION_MODEL,
            effort: NIS2_EVALUATION_EFFORT,
            maxTokens: NIS2_EVALUATION_MAX_TOKENS,
            timeoutMs: NIS2_EVALUATION_TIMEOUT_MS,
            maxAnswerChars: MAX_ANSWER_CHARS,
            system: prompt.system,
            user: prompt.user,
            jsonSchema: DOMAIN_ANSWER_JSON_SCHEMA,
            answer: DomainAnswerSchema,
            signal,
        });
        if (!result.ok) return result;
        const { answer, ...served } = result;
        return { ...served, answers: answer.answers };
    }
}

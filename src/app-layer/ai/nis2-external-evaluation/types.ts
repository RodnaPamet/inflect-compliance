/**
 * The contract between the external-assessment evaluation (#6288) and the
 * model that drafts its verdicts. Pure types and schemas: no I/O.
 *
 * @module app-layer/ai/nis2-external-evaluation/types
 */
import { z } from 'zod';

/** What the model may answer for one question. */
export const MODEL_VERDICTS = ['MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE'] as const;
export type ModelVerdict = (typeof MODEL_VERDICTS)[number];

/** What an item may hold: the model's verdicts, or NOT_ASSESSED with a reason. */
export type ItemVerdict = ModelVerdict | 'NOT_ASSESSED';

/** Why a question was not assessed, or why its verdict was lowered. */
export type ItemVerdictReason =
    | 'GUARD_BLOCKED'
    | 'MODEL_FAILED'
    | 'MODEL_REFUSED'
    | 'MODEL_OMITTED'
    | 'NO_PASSAGES'
    | 'RETRIEVAL_FAILED'
    | 'NO_VERIFIED_CITATION';

/** Bounds on what the model writes. Longer text is cut, never refused. */
export const LIMITS = {
    rationale: 1200,
    gap: 1200,
    remediationStep: 500,
    remediationSteps: 6,
    citations: 4,
    quoteMin: 12,
    quoteMax: 400,
} as const;

/**
 * One question's answer as the model writes it. Lenient on length (the
 * caller cuts to `LIMITS`), strict on shape: a wrong shape is not an answer.
 */
export const ModelAnswerSchema = z.object({
    questionId: z.string().min(1).max(64),
    verdict: z.enum(MODEL_VERDICTS),
    rationale: z.string(),
    gap: z.string(),
    remediation: z.array(z.string()),
    citations: z.array(z.object({ passage: z.string(), quote: z.string() })),
});
export type ModelAnswer = z.infer<typeof ModelAnswerSchema>;

export const DomainAnswerSchema = z.object({ answers: z.array(ModelAnswerSchema) });

/**
 * The same shape as a JSON schema for the Messages API's structured output
 * (`output_config.format`). That feature does not take length or count
 * constraints, so `LIMITS` are applied after parsing.
 */
export const DOMAIN_ANSWER_JSON_SCHEMA = {
    type: 'object',
    properties: {
        answers: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    questionId: { type: 'string' },
                    verdict: { type: 'string', enum: [...MODEL_VERDICTS] },
                    rationale: { type: 'string' },
                    gap: { type: 'string' },
                    remediation: { type: 'array', items: { type: 'string' } },
                    citations: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: { passage: { type: 'string' }, quote: { type: 'string' } },
                            required: ['passage', 'quote'],
                            additionalProperties: false,
                        },
                    },
                },
                required: ['questionId', 'verdict', 'rationale', 'gap', 'remediation', 'citations'],
                additionalProperties: false,
            },
        },
    },
    required: ['answers'],
    additionalProperties: false,
} as const;

/** One gap question as the prompt states it. */
export interface PromptQuestion {
    readonly id: string;
    readonly text: string;
    readonly plainText: string;
    readonly legalBasis: string;
}

/** One passage as the prompt states it, under a run-local id (`P1`, `P2`, …). */
export interface PromptPassage {
    readonly ref: string;
    readonly fileName: string;
    readonly page: number | null;
    readonly sectionPath: string | null;
    readonly text: string;
}

export interface DomainPrompt {
    readonly system: string;
    readonly user: string;
}

export type DomainEvaluation =
    | {
          readonly ok: true;
          readonly answers: readonly ModelAnswer[];
          /** The model that answered: the response's own, so a fallback shows. */
          readonly model: string;
          readonly tokensIn: number;
          readonly tokensOut: number;
      }
    | {
          readonly ok: false;
          readonly reason: 'MODEL_FAILED' | 'MODEL_REFUSED';
          /** A short code for logs: an HTTP status, `TIMEOUT`, `UNPARSEABLE`, … Never model text. */
          readonly detail: string;
          readonly model: string | null;
          readonly tokensIn: number;
          readonly tokensOut: number;
      };

export interface Nis2Evaluator {
    /** `anthropic` or `stub`: recorded on the run and in the decision log. */
    readonly provider: 'anthropic' | 'stub';
    /** The model asked for; the answer names the one that answered. */
    readonly model: string;
    evaluateDomain(prompt: DomainPrompt, signal?: AbortSignal): Promise<DomainEvaluation>;
}

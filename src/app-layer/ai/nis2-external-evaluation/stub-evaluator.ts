/**
 * The external-assessment evaluator with no model (#6288): for development
 * and tests, where no Anthropic key is configured. Never chosen in
 * production (`index.ts`).
 *
 * It answers NO_EVIDENCE for every question, with a rationale that says no
 * model read the passages. It cites nothing, so the citation check has
 * nothing to lower, and a run it served says `stub` on its provider.
 *
 * @module app-layer/ai/nis2-external-evaluation/stub-evaluator
 */
import type { DomainEvaluation, DomainPrompt, Nis2Evaluator } from './types';

export const STUB_EVALUATION_MODEL = 'stub';

export class StubNis2Evaluator implements Nis2Evaluator {
    readonly provider = 'stub' as const;
    readonly model = STUB_EVALUATION_MODEL;

    async evaluateDomain(prompt: DomainPrompt): Promise<DomainEvaluation> {
        const ids = [...prompt.user.matchAll(/^\[([^\]\s]+)\]/gm)].map((m) => m[1]);
        return {
            ok: true,
            model: STUB_EVALUATION_MODEL,
            tokensIn: 0,
            tokensOut: 0,
            answers: ids.map((questionId) => ({
                questionId,
                verdict: 'NO_EVIDENCE' as const,
                rationale: 'No model is configured in this deployment, so the passages were not read.',
                gap: '',
                remediation: [],
                citations: [],
            })),
        };
    }
}

/**
 * Which evaluator an external-assessment evaluation may use (#6288).
 *
 * ── RESIDENCY IS STRUCTURAL ─────────────────────────────────────────────
 *
 * The LOCAL_ONLY branch RETURNS first, before a key is read or anything is
 * constructed. There is no local evaluator: a LOCAL_ONLY workspace's client
 * documents never leave the deployment, so its evaluation is refused by name.
 *
 * With no Anthropic key: the stub, outside production; a refusal in it, so a
 * production run never presents unread passages as an evaluation.
 *
 * The caller asks the business-data acknowledgement first (`usecases/
 * nis2-external-evaluation.ts`): this factory decides WHERE, not WHETHER.
 *
 * @module app-layer/ai/nis2-external-evaluation
 */
import { env } from '@/env';
import { AnthropicNis2Evaluator } from './anthropic-evaluator';
import { StubNis2Evaluator } from './stub-evaluator';
import type { Nis2Evaluator } from './types';

export type EvaluatorChoice =
    | { readonly ok: true; readonly evaluator: Nis2Evaluator }
    | { readonly ok: false; readonly reason: 'LOCAL_ONLY_RESIDENCY' | 'MODEL_NOT_CONFIGURED' };

export function getNis2Evaluator(sel: { residency?: 'EXTERNAL' | 'LOCAL_ONLY' | null }): EvaluatorChoice {
    // ── HARD residency invariant, decided before anything else ──────────
    if (sel.residency === 'LOCAL_ONLY') return { ok: false, reason: 'LOCAL_ONLY_RESIDENCY' };

    const key = env.ANTHROPIC_API_KEY?.trim();
    if (!key) {
        return env.NODE_ENV === 'production'
            ? { ok: false, reason: 'MODEL_NOT_CONFIGURED' }
            : { ok: true, evaluator: new StubNis2Evaluator() };
    }
    return { ok: true, evaluator: new AnthropicNis2Evaluator(key, env.ANTHROPIC_WORKSPACE_ID?.trim() || null) };
}

export * from './types';
export { buildDomainPrompt, escapePassageText, EVALUATION_SYSTEM_PROMPT } from './prompt';
export { checkAnswer, foldForMatch, type CitablePassage, type CheckedAnswer, type VerifiedCitation } from './citations';
export { NIS2_EVALUATION_MODEL } from './anthropic-evaluator';
export { StubNis2Evaluator, STUB_EVALUATION_MODEL } from './stub-evaluator';

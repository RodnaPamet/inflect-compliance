'use client';

/**
 * How the PM module draws a proposal in the review (Islestone module 7.1a),
 * wherever one is reviewed. A plan has a drawing, and an answer (7.8a); what it
 * cannot read, from a server of another release, is shown as the plain fields it
 * was handed.
 */
import type { ModuleProposalPreviewProps } from '@/components/agentic/module-proposal-previews';
import { AnswerShown } from '@/lib/pm/answer/types';
import { PlanStored } from '@/lib/pm/plan/types';

import { AnswerPreview } from './AnswerPreview';
import { PlanPreview } from './PlanPreview';

export function ProposalPreview({ preview, fallback }: ModuleProposalPreviewProps) {
    const plan = preview.action === 'plan' ? PlanStored.safeParse(preview.payload) : null;
    if (plan?.success) return <PlanPreview plan={plan.data} />;
    const answer = preview.action === 'answer' ? AnswerShown.safeParse(preview.payload) : null;
    return answer?.success ? <AnswerPreview answer={answer.data} /> : fallback;
}

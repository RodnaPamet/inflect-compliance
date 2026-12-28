'use client';

/**
 * How the PM module draws a proposal in the review (Islestone module 7.1a),
 * wherever one is reviewed. A plan has a drawing, an answer (7.8a), and a change
 * of a project's dates (7.5b); what it cannot read, from a server of another
 * release, is shown as the plain fields it was handed.
 */
import type { ModuleProposalPreviewProps } from '@/components/agentic/module-proposal-previews';
import { AnswerShown } from '@/lib/pm/answer/types';
import { PlanShown } from '@/lib/pm/plan/types';
import { ScheduleChangeShown } from '@/lib/pm/schedule-change/types';

import { AnswerPreview } from './AnswerPreview';
import { PlanPreview } from './PlanPreview';
import { ScheduleChangePreview } from './ScheduleChangePreview';

export function ProposalPreview({ preview, fallback }: ModuleProposalPreviewProps) {
    const plan = preview.action === 'plan' ? PlanShown.safeParse(preview.payload) : null;
    if (plan?.success) return <PlanPreview plan={plan.data} />;
    const dates = preview.action === 'schedule_change' ? ScheduleChangeShown.safeParse(preview.payload) : null;
    if (dates?.success) return <ScheduleChangePreview change={dates.data} />;
    const answer = preview.action === 'answer' ? AnswerShown.safeParse(preview.payload) : null;
    return answer?.success ? <AnswerPreview answer={answer.data} /> : fallback;
}

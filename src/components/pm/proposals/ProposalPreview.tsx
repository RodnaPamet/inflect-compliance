'use client';

/**
 * How the PM module draws a proposal in the review (Islestone module 7.1a),
 * wherever one is reviewed. Only a plan has a drawing; what it cannot read, from
 * a server of another release, is shown as the plain fields it was handed.
 */
import type { ModuleProposalPreviewProps } from '@/components/agentic/module-proposal-previews';
import { PlanStored } from '@/lib/pm/plan/types';

import { PlanPreview } from './PlanPreview';

export function ProposalPreview({ preview, fallback }: ModuleProposalPreviewProps) {
    const plan = preview.action === 'plan' ? PlanStored.safeParse(preview.payload) : null;
    return plan?.success ? <PlanPreview plan={plan.data} /> : fallback;
}

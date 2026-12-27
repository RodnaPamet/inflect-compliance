'use client';

/**
 * How a module draws a proposal of its own that a flat list of fields reads
 * poorly (Islestone module 7.1a), or `null` for one that has none.
 *
 * The one file of the review that names a module's components, through the seam
 * in `eslint-rules/module-boundaries.js`, as `components/assistant/module-records.tsx`
 * is for the assistant's answers. `ProposalDiffPanel` mounts it, so the review
 * queue, a module's page and the assistant's card show the same drawing. Each is
 * a chunk of its own, fetched with the first such proposal on screen.
 *
 * WHOEVER CAN PRESS APPROVE HAS THE PROPOSAL ABOVE IT. The fields stand in its
 * place while the drawing loads, where its chunk does not arrive, and where it
 * cannot read what it was handed; they hold every text of it.
 */
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';

import type { ModuleProposalPreviewData } from '@/lib/agentic/proposal-diff-status';
import type { GrantedModuleId } from '@/lib/modules/gate';

export interface ModuleProposalPreviewProps {
    readonly preview: ModuleProposalPreviewData;
    /** The proposal as plain fields. */
    readonly fallback: ReactNode;
}

const Fields = ({ fallback }: ModuleProposalPreviewProps) => fallback;

const MODULE_PROPOSAL_PREVIEWS: Readonly<Record<GrantedModuleId, ComponentType<ModuleProposalPreviewProps> | null>> = {
    CRM: null,
    ERP: null,
    PM: lazy(() =>
        import('@/components/pm/proposals/ProposalPreview').then(
            (m) => ({ default: m.ProposalPreview }),
            () => ({ default: Fields }),
        ),
    ),
};

export function ModuleProposalPreview({ preview, fallback }: ModuleProposalPreviewProps) {
    const Preview = MODULE_PROPOSAL_PREVIEWS[preview.module];
    return Preview ? (
        <Suspense fallback={fallback}>
            <Preview preview={preview} fallback={fallback} />
        </Suspense>
    ) : (
        fallback
    );
}

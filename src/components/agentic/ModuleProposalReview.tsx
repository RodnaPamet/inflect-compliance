'use client';

/**
 * One proposal of a module's agent that waits for a person, on the module's own
 * page beside the record it is about (Islestone module 6.3e; U25). The review
 * queue shows the same proposal to whoever may open that.
 *
 * THE DIFF PANEL HOLDS THE APPROVE CONTROL, here as in the queue and on the
 * canvas: `ProposalDiffPanel` renders what approving would do and the control
 * under it, so nobody reaches the one without the other. Nothing here folds
 * away, and whoever mounts this does not fold it away either
 * (`tests/guards/agent-proposal-review-observability.test.ts`).
 *
 * What the server withheld, and what the output guard marked, is decided in the
 * queue alone, and this says so. Who may decide on this page is the module's
 * answer (`mayDecide`), with the module's sentence for everybody else; what the
 * proposal itself asks of them is in its `review`.
 *
 * What it would change was fixed when the agent proposed it, so reading the page
 * again under a reviewer never swaps what they are reading.
 */
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';

import { ProposalDiffPanel } from '@/components/agentic/ProposalDiffPanel';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { ApiClientError } from '@/lib/api-client';
import { proposalKindLabelKey } from '@/lib/agentic/proposal-labels';
import { proposalRefusalKey } from '@/lib/agentic/proposal-refusal-keys';
import type { ModuleProposalDecision, ModuleProposalReview as Review, ModuleProposalView } from '@/lib/modules/agent-proposal-view';

/** Why a decision was refused: the answer as it came, and the module's words for it where the queue has none. */
export interface ProposalDecisionRefusal {
    error: unknown;
    text: string;
}

/** The queue's own words for a refusal it knows. */
function refusalKeyOf(error: unknown) {
    return error instanceof ApiClientError ? proposalRefusalKey({ error: { details: error.details as { reason?: unknown } | undefined } }) : null;
}

/** What a module's proposal is, in the queue's own words: "Work item change". */
export function useModuleProposalKind({ sourceModule, moduleAction }: Pick<ModuleProposalView, 'sourceModule' | 'moduleAction'>): string {
    const t = useTranslations('agents');
    const key = proposalKindLabelKey('MODULE', { sourceModule, moduleAction });
    return key ? t(key) : moduleAction;
}

export function ModuleProposalReview({
    proposal,
    review,
    from,
    mayDecide,
    whoDecides,
    queueHref,
    onDecide,
}: {
    proposal: Pick<ModuleProposalView, 'id' | 'sourceModule' | 'moduleAction'>;
    review: Review;
    /** Who proposed it, in the module's words. */
    from: string;
    mayDecide: boolean;
    /** Said to a reader who may not decide it on this page. */
    whoDecides: string;
    /** The proposal in the review queue, for a reader who may open that. */
    queueHref: string | null;
    /** Decide it; null when that was done. */
    onDecide: (decision: ModuleProposalDecision) => Promise<ProposalDecisionRefusal | null>;
}) {
    const t = useTranslations('agents');
    const [deciding, setDeciding] = useState<ModuleProposalDecision | null>(null);
    const [error, setError] = useState<string | null>(null);
    const kind = useModuleProposalKind(proposal);
    const decide = async (decision: ModuleProposalDecision) => {
        setDeciding(decision);
        setError(null);
        const refused = await onDecide(decision);
        const known = refused && refusalKeyOf(refused.error);
        setDeciding(null);
        setError(known ? t(`proposals.refused.${known}`) : (refused?.text ?? null));
    };

    // The queue's alone: not shown here whole, or marked by the guard.
    const elsewhere = review.withheld ? t(`proposals.onPage.withheld.${review.withheld}`) : review.flagged ? t('proposals.onPage.flagged') : null;
    const required = review.approvalsRequired ?? 1;
    const note = (text: string) => <span className="text-xs text-content-muted">{text}</span>;

    return (
        <div role="group" aria-label={kind} data-testid={`module-proposal-${proposal.id}`} className="space-y-default rounded-md border border-border-subtle p-3">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <div className="flex min-w-0 flex-wrap items-center gap-tight text-xs text-content-muted">
                    <StatusBadge variant="info">{kind}</StatusBadge>
                    {review.flagged && <StatusBadge variant="error">{t('proposals.guard.flaggedBadge')}</StatusBadge>}
                    <span>{from}</span>
                    {review.expiresAt && <span>{t('proposals.onPage.decideBy', { date: formatDateTime(review.expiresAt) })}</span>}
                    {required > 1 && <span>{t('proposals.onPage.approvals', { recorded: review.approvalsRecorded, required })}</span>}
                </div>
                {mayDecide && !elsewhere && review.mayReject && (
                    <Button
                        variant="ghost"
                        size="sm"
                        text={t('proposals.reject')}
                        aria-label={t('proposals.onPage.rejectKind', { kind })}
                        disabled={deciding !== null}
                        loading={deciding === 'reject'}
                        onClick={() => void decide('reject')}
                    />
                )}
            </div>
            {elsewhere && (
                <InlineNotice variant="warning">
                    {elsewhere}{' '}
                    {queueHref ? (
                        <Link href={queueHref} className="underline">
                            {t('proposals.onPage.openInQueue')}
                        </Link>
                    ) : (
                        t('proposals.onPage.askAdministrator')
                    )}
                </InlineNotice>
            )}
            {review.diff && (
                <ProposalDiffPanel
                    proposalId={proposal.id}
                    diff={review.diff}
                    approveAction={
                        elsewhere ? null : !mayDecide ? (
                            note(whoDecides)
                        ) : review.signedByReader ? (
                            note(t('proposals.signedByYou'))
                        ) : !review.mayReject ? (
                            note(t('runs.needsWrite'))
                        ) : !review.mayApprove ? (
                            note(t('proposals.approveNeedsKindPermission'))
                        ) : (
                            <Button
                                variant="secondary"
                                size="sm"
                                text={t('proposals.approve')}
                                aria-label={t('proposals.onPage.approveKind', { kind })}
                                disabled={deciding !== null}
                                loading={deciding === 'approve'}
                                onClick={() => void decide('approve')}
                            />
                        )
                    }
                />
            )}
            {error && <InlineNotice variant="error">{error}</InlineNotice>}
        </div>
    );
}

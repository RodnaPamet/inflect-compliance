'use client';

/**
 * A PM work item's review section (Islestone module A13d3; Islestone's
 * `detail/ReviewSteps.tsx`, same licensor, its ADR 0009 and owner decisions
 * 148 to 165), on the Overview of the page and the sheet: the live round's
 * review steps with their reviewers, statuses, due days and responses; "Send
 * for review"; the steps not yet opened, edited one at a time; Sign off and
 * Return (text is required to Return), and changing a response while the step
 * is open; skip, withdraw, add or remove a reviewer; "changed since signed
 * off"; and the earlier rounds, read-only.
 *
 * Every button follows the `viewer` the server answered with
 * (`reviewAffordances`): this file never asks a role, a key or who the
 * assignee is. Removing a reviewer and removing a step go through the undo
 * toast (`use-review.ts`). `LazyReviewSteps` in the detail loads it apart from
 * the page.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useRemovalWaits } from '@/lib/hooks/pending-removals';
import type { ReviewOutcomeValue, ReviewRoundData, ReviewStepData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { draftOf, liveRound, pendingSteps, reviewPath, useReviewWrites, useWorkItemReview, type ReviewStepDraft } from '../data/use-review';
import { memberLabel, useMembers } from '../data/use-work-config';
import { RespondDialog } from './ReviewRespondDialog';
import { StepEditorDialog } from './ReviewStepEditor';
import { ReviewStepItem, type NameOf, type StepActions } from './ReviewStepItem';

function useNameOf(): NameOf {
    const tName = useTranslations('modules.pm.workItems');
    const { byId } = useMembers();
    return (userId) => (userId ? (memberLabel(byId.get(userId)) ?? tName('detail.formerMember')) : tName('detail.system'));
}

// ─── A round ──────────────────────────────────────────────────────────────

/** "Round 1: Returned by Ana on 3 Dec 2026". */
function roundLine(round: ReviewRoundData, nameOf: NameOf, t: (key: string, values?: Record<string, string | number>) => string): string {
    const status = t(`roundStatus.${round.status}`);
    if (!round.endedAt) return t('roundHeading', { number: round.number, status });
    const date = formatDate(round.endedAt);
    return round.endedByUserId
        ? t('roundEndedBy', { number: round.number, status, name: nameOf(round.endedByUserId), date })
        : t('roundEnded', { number: round.number, status, date });
}

// ─── The section ──────────────────────────────────────────────────────────

export interface ReviewStepsProps {
    workItemId: string;
    /** The item's project: whose recipient lists a step may name beside the workspace's. */
    projectId: string;
    viewerId: string;
}

export function ReviewSteps({ workItemId, projectId, viewerId }: ReviewStepsProps) {
    const tReview = useTranslations('modules.pm.workItems.review');
    const { data: review, error } = useWorkItemReview(workItemId);
    const writes = useReviewWrites(workItemId);
    // A write of the steps sends the whole list with the round's version, and "Send for review" opens the round the
    // server has: after either, the removal that still waits is refused or wrong. Both open again when its toast goes.
    const removalWaits = useRemovalWaits(useTenantApiUrl()(reviewPath(workItemId)));
    const nameOf = useNameOf();
    const headingId = useId();
    const [editing, setEditing] = useState<{ index: number | null } | null>(null);
    const [responding, setResponding] = useState<{ step: ReviewStepData; outcome: ReviewOutcomeValue } | null>(null);

    const live = liveRound(review);
    const pending = pendingSteps(live);
    const ended = (review?.rounds ?? []).filter((r) => r !== live);
    const lastEnded = ended[0] ?? null;
    const viewer = review?.viewer;

    const savePending = (drafts: ReviewStepDraft[]) => writes.setSteps(live, drafts);
    const actions: StepActions = {
        respond: (step, outcome) => setResponding({ step, outcome }),
        edit: (index) => setEditing({ index }),
        move: (index, by) => {
            const drafts = pending.map(draftOf);
            const [moved] = drafts.splice(index, 1);
            drafts.splice(index + by, 0, moved!);
            void savePending(drafts).then((failure) => failure && writes.reportFailure(failure));
        },
        remove: (step) => live && writes.removeStep(live, step),
        skip: (step) => live && void writes.skip(live, step),
        addReviewer: (step, userId) => void writes.addReviewer(step, userId),
        removeReviewer: (step, userId) => writes.removeReviewer(step, userId, nameOf(userId)),
    };

    const mineOn = (step: ReviewStepData) => step.reviewers.find((r) => r.userId === viewerId && r.withdrawnAt === null && r.outcome !== null);

    return (
        <section aria-labelledby={headingId} className="space-y-default" data-testid="pm-review-steps">
            <Heading level={3} as="h2" id={headingId}>
                {tReview('title')}
            </Heading>
            {error && <p role="alert">{tReview('loadFailed')}</p>}
            {review && (
                <>
                    {/* How the last round ended, while the next waits to be sent. */}
                    {live?.status === 'PLANNED' && lastEnded && (lastEnded.status === 'RETURNED' || lastEnded.status === 'WITHDRAWN') && (
                        <p role="status" className="text-sm text-content-warning">
                            {tReview(`afterRound.${lastEnded.status}`, { number: lastEnded.number, next: live.number })}
                        </p>
                    )}
                    {!live && lastEnded && <p className="text-sm text-content-muted">{roundLine(lastEnded, nameOf, tReview)}</p>}
                    {!live && !lastEnded && <p className="text-sm text-content-muted">{tReview('none')}</p>}
                    {live && (
                        <div className="space-y-tight">
                            <p className="text-sm text-content-emphasis">{roundLine(live, nameOf, tReview)}</p>
                            {live.steps.length === 0 && <p className="text-sm text-content-muted">{tReview('noSteps')}</p>}
                            <ol className="space-y-tight" aria-label={tReview('stepsOfRound', { number: live.number })}>
                                {live.steps.map((step) => {
                                    const index = pending.indexOf(step);
                                    return (
                                        <ReviewStepItem
                                            key={step.id}
                                            projectId={projectId}
                                            step={step}
                                            round={live}
                                            review={review}
                                            viewerId={viewerId}
                                            nameOf={nameOf}
                                            headingLevel={3}
                                            pendingIndex={viewer?.editSteps && index !== -1 ? index : null}
                                            locked={removalWaits}
                                            pendingCount={pending.length}
                                            actions={actions}
                                        />
                                    );
                                })}
                            </ol>
                        </div>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        {viewer?.editSteps && <Button variant="secondary" size="sm" text={tReview('addStep')} disabled={removalWaits} onClick={() => setEditing({ index: null })} />}
                        {viewer?.send && live && <Button variant="primary" size="sm" text={tReview('send')} disabled={removalWaits} onClick={() => void writes.send(live)} />}
                        {viewer?.withdraw && live && <Button variant="ghost" size="sm" text={tReview('withdraw')} onClick={() => void writes.withdraw(live)} />}
                    </div>
                    {ended.length > 0 && (
                        <div className="space-y-tight">
                            <Heading level={3}>{tReview('earlierRounds')}</Heading>
                            {ended.map((round) => (
                                <details key={round.id} className="rounded-md border border-border-subtle p-2">
                                    <summary className="cursor-pointer text-sm">{roundLine(round, nameOf, tReview)}</summary>
                                    <ol className="mt-2 space-y-tight" aria-label={tReview('stepsOfRound', { number: round.number })}>
                                        {round.steps.map((step) => (
                                            <ReviewStepItem
                                                key={step.id}
                                                projectId={projectId}
                                                step={step}
                                                round={round}
                                                review={review}
                                                viewerId={viewerId}
                                                nameOf={nameOf}
                                                headingLevel={4}
                                                pendingIndex={null}
                                                pendingCount={0}
                                                actions={null}
                                            />
                                        ))}
                                    </ol>
                                </details>
                            ))}
                        </div>
                    )}
                </>
            )}
            {editing && (
                <StepEditorDialog
                    projectId={projectId}
                    namedLists={(editing.index !== null && pending[editing.index]?.lists) || []}
                    initial={editing.index !== null && pending[editing.index] ? draftOf(pending[editing.index]!) : null}
                    onClose={() => setEditing(null)}
                    onSave={(draft) => {
                        const drafts = pending.map(draftOf);
                        if (editing.index === null) drafts.push(draft);
                        else drafts[editing.index] = draft;
                        return savePending(drafts);
                    }}
                />
            )}
            {responding && (
                <RespondDialog
                    step={responding.step}
                    outcome={responding.outcome}
                    previous={(() => {
                        const mine = mineOn(responding.step);
                        return mine?.outcome ? { outcome: mine.outcome, text: mine.responseText } : null;
                    })()}
                    onClose={() => setResponding(null)}
                    onSave={(outcome, text) => writes.respond(responding.step, outcome, text)}
                />
            )}
        </section>
    );
}

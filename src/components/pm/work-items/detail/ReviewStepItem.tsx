'use client';

/**
 * One step of a review round, live or ended (Islestone modules A13d3 and A13e;
 * Islestone's `StepItem` of `ReviewSteps.tsx`, same licensor): its state, whom
 * it asks and through which recipient list, when it is due, each reviewer's answer, and what the server lets
 * this reader do with it (`review.viewer`). An ended round passes no
 * `actions` and offers nothing.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { changedSinceSignedOff } from '@/app-layer/domain/pm/review-steps';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ReviewOutcomeValue, ReviewRoundData, ReviewStepData, WorkItemReviewData } from '@/lib/pm/work-items/types';

import { AwayBadge } from '../badges';
import { memberChoice, useMembers, useMembersOf } from '../data/use-work-config';

export type NameOf = (userId: string | null) => string;

const STEP_VARIANT = { PENDING: 'neutral', OPEN: 'info', COMPLETED: 'success', RETURNED: 'warning', SKIPPED: 'neutral', WITHDRAWN: 'neutral' } as const;

export interface StepActions {
    respond: (step: ReviewStepData, outcome: ReviewOutcomeValue) => void;
    edit: (index: number) => void;
    move: (index: number, by: -1 | 1) => void;
    remove: (step: ReviewStepData) => void;
    skip: (step: ReviewStepData) => void;
    addReviewer: (step: ReviewStepData, userId: string) => void;
    removeReviewer: (step: ReviewStepData, userId: string) => void;
}

export function ReviewStepItem({
    step,
    round,
    review,
    viewerId,
    nameOf,
    headingLevel,
    pendingIndex,
    pendingCount,
    locked = false,
    actions,
    projectId,
}: {
    /** The item's project, whose people a step may ask. */
    projectId: string;
    step: ReviewStepData;
    round: ReviewRoundData;
    review: WorkItemReviewData;
    viewerId: string;
    nameOf: NameOf;
    headingLevel: 3 | 4;
    /** The step's index among the steps not yet opened, when it is one and may be edited. */
    pendingIndex: number | null;
    pendingCount: number;
    /** Another step's removal can still be taken back: nothing else is changed until then. */
    locked?: boolean;
    actions: StepActions | null;
}) {
    const tStep = useTranslations('modules.pm.workItems.review');
    const tItem = useTranslations('modules.pm.workItems');
    const { members } = useMembersOf(projectId, actions !== null);
    const { byId } = useMembers();
    const headingId = useId();
    const viewer = review.viewer;
    const live = round.status === 'PLANNED' || round.status === 'OPEN';
    const listName = new Map(step.lists.map((l) => [l.id, l.name]));
    const mine = step.reviewers.find((r) => r.userId === viewerId && r.withdrawnAt === null);
    const canRespond = actions && viewer.respondStepId === step.id;
    const canSkip = actions && viewer.skip && round.status === 'OPEN' && (step.status === 'OPEN' || step.status === 'PENDING');
    const onStep = new Set(step.reviewers.map((r) => r.userId));
    const addOptions = members.filter((m) => !onStep.has(m.id)).map((m) => ({ value: m.id, label: memberChoice(m) ?? tItem('detail.unknownMember') }));

    return (
        <ShadedRow as="li" className="space-y-tight" aria-labelledby={headingId} data-testid={`pm-review-step-${step.id}`}>
            <div className="flex flex-wrap items-baseline gap-tight">
                <Heading id={headingId} level={3} as={headingLevel === 3 ? 'h3' : 'h4'}>
                    {step.name}
                </Heading>
                <StatusBadge variant={STEP_VARIANT[step.status]} icon={null} size="sm" tone="subtle">
                    {tStep(`stepStatus.${step.status}`)}
                </StatusBadge>
                <span className="text-xs text-content-muted">{tStep(`mode.${step.mode}`)}</span>
                <span className="text-xs text-content-muted">
                    {step.dueOn ? tStep('dueOn', { date: formatDate(step.dueOn) }) : tStep('dueIn', { days: step.dueInWorkingDays })}
                </span>
            </div>
            {step.skipReason && (
                <p className="text-xs text-content-muted">{tStep(`skipped.${step.skipReason}`, { name: nameOf(step.skippedByUserId) })}</p>
            )}
            {step.noReviewersLeft && (
                <p role="status" className="text-xs text-content-warning">
                    {tStep('nobodyLeft')}
                </p>
            )}
            {step.lists.length > 0 && (
                <p className="text-xs text-content-muted">
                    {tStep('listsNamed', { lists: step.lists.map((l) => (l.archived ? tStep('archivedList', { name: l.name }) : l.name)).join(', ') })}
                </p>
            )}
            <ul className="space-y-tight" aria-label={tStep('reviewersOf', { step: step.name })}>
                {step.reviewers.map((r) => {
                    const name = nameOf(r.userId);
                    const changed = changedSinceSignedOff(r, round.status, review.itemVersion);
                    const removable = actions && viewer.skip && step.status === 'OPEN' && r.outcome === null && r.withdrawnAt === null;
                    return (
                        <li key={r.userId} className="text-sm">
                            <div className="flex flex-wrap items-center gap-tight">
                                <span className={r.withdrawnAt ? 'text-content-muted line-through' : undefined}>{name}</span>
                                {live && r.withdrawnAt === null && r.outcome === null && <AwayBadge away={byId.get(r.userId)?.away} />}
                                {r.viaRecipientListId && (
                                    <span className="text-xs text-content-muted">{tStep('via', { list: listName.get(r.viaRecipientListId) ?? tStep('aList') })}</span>
                                )}
                                <span className="text-xs text-content-muted">
                                    {r.withdrawnAt
                                        ? tStep(`withdrawn.${r.withdrawnReason ?? 'REMOVED_BY_PERSON'}`)
                                        : r.outcome
                                          ? tStep(`outcome.${r.outcome}`)
                                          : step.status === 'PENDING'
                                            ? tStep('notAskedYet')
                                            : tStep('pending')}
                                </span>
                                {r.respondedAt && <span className="text-xs text-content-muted">{formatDateTime(r.respondedAt)}</span>}
                                {changed && (
                                    <StatusBadge variant="warning" icon={null} size="sm" tone="subtle">
                                        {tStep('changedSinceSignedOff')}
                                    </StatusBadge>
                                )}
                                {removable && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        text={tStep('remove')}
                                        aria-label={tStep('removeReviewer', { name, step: step.name })}
                                        onClick={() => actions.removeReviewer(step, r.userId)}
                                    />
                                )}
                            </div>
                            {r.responseText && <p className="mt-1 whitespace-pre-wrap rounded bg-bg-subtle p-2 text-sm">{r.responseText}</p>}
                        </li>
                    );
                })}
            </ul>
            {step.reviewers.length === 0 && step.lists.length === 0 && <p className="text-xs text-content-muted">{tStep('nobodyYet')}</p>}
            {actions && (
                <div className="flex flex-wrap items-center gap-tight">
                    {canRespond && (
                        <>
                            {mine?.outcome && (
                                <span className="text-xs text-content-muted">{tStep('youResponded', { outcome: tStep(`outcome.${mine.outcome}`) })}</span>
                            )}
                            <Button
                                variant="primary"
                                size="sm"
                                text={tStep('signOff')}
                                aria-label={tStep('signOffStep', { step: step.name })}
                                onClick={() => actions.respond(step, 'SIGNED_OFF')}
                            />
                            <Button
                                variant="secondary"
                                size="sm"
                                text={tStep('return')}
                                aria-label={tStep('returnStep', { step: step.name })}
                                onClick={() => actions.respond(step, 'RETURNED')}
                            />
                        </>
                    )}
                    {live && viewer.editSteps && step.status === 'OPEN' && (
                        <Combobox
                            selected={null}
                            setSelected={(o) => o && actions.addReviewer(step, o.value)}
                            options={addOptions}
                            caret
                            placeholder={tStep('addReviewer')}
                            searchPlaceholder={tStep('editor.searchMembers')}
                            buttonProps={{ 'aria-label': tStep('addReviewerTo', { step: step.name }) }}
                        />
                    )}
                    {pendingIndex !== null && (
                        <>
                            <Button variant="ghost" size="sm" text={tStep('edit')} aria-label={tStep('editStep', { step: step.name })} disabled={locked} onClick={() => actions.edit(pendingIndex)} />
                            <Button
                                variant="ghost"
                                size="sm"
                                text={tStep('moveUp')}
                                aria-label={tStep('moveStepUp', { step: step.name })}
                                disabled={locked || pendingIndex === 0}
                                onClick={() => actions.move(pendingIndex, -1)}
                            />
                            <Button
                                variant="ghost"
                                size="sm"
                                text={tStep('moveDown')}
                                aria-label={tStep('moveStepDown', { step: step.name })}
                                disabled={locked || pendingIndex === pendingCount - 1}
                                onClick={() => actions.move(pendingIndex, 1)}
                            />
                            <Button variant="ghost" size="sm" text={tStep('remove')} aria-label={tStep('removeStep', { step: step.name })} disabled={locked} onClick={() => actions.remove(step)} />
                        </>
                    )}
                    {canSkip && (
                        <Button
                            variant="ghost"
                            size="sm"
                            text={step.noReviewersLeft ? tStep('closeStep') : tStep('skip')}
                            aria-label={step.noReviewersLeft ? tStep('closeStepNamed', { step: step.name }) : tStep('skipStep', { step: step.name })}
                            onClick={() => actions.skip(step)}
                        />
                    )}
                </div>
            )}
        </ShadedRow>
    );
}

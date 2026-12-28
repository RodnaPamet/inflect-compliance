/**
 * The in-transaction core of review steps (Islestone modules A13a and A13e; Islestone's
 * `usecases/review-engine.ts`, its ADR 0009 and owner decisions 149 to 163,
 * same licensor): opening a step, settling it after a response, a skip or a
 * withdrawal, ending a round, copying the next one, and the waiting-on
 * interplay. Every caller has locked the item first
 * (`WorkItemRepository.lockForWrite`) and passes its gate row.
 *
 * Callers: the review usecases (`./work-item-review.ts`), every state path
 * into a closed category and every item delete (`endOpenRoundsOnClose`,
 * `endOpenRoundsInState`), member removal (`withdrawReviewerRowsOfUser`) and
 * every assignee change (`withdrawNewAssigneeRows`). It says who is to hear
 * next to what happened (`ringReview…` in `./bells.ts`); the bells are written
 * after the commit.
 *
 * Rules held here and by the database together:
 *   - zero is never complete: a step that resolves to nobody is refused when
 *     a round is sent (`NO_REVIEWERS`), and a step left with nobody stays
 *     open, flagged (`evaluateStep`), never completed;
 *   - a step's recipient lists become people when it opens, through the one
 *     resolver (`resolveListRecipients`), and never again: a later change of a
 *     list asks nobody new and takes nobody away;
 *   - nothing ended is rewritten: children are ended before their parents
 *     (reviewer rows, then the step, then the round), because the triggers
 *     freeze every row of an ended step or round;
 *   - waiting on: cleared when a round opens; set to the active assignee of
 *     an open item when a round completes or is returned; untouched when a
 *     round is withdrawn.
 *
 * Due days count working days on the item's team's working calendar, else
 * the workspace's, from "today" in that calendar's zone
 * (`resolveWorkingCalendars`, A14b); a stored `dueOn` never moves.
 */
import type { ReviewStepMode } from '@prisma/client';

import { afterStepEnds, evaluateStep, nextPendingStep } from '@/app-layer/domain/pm/review-steps';
import { epochDayToDate, todayIn, workingDaysAfter } from '@/app-layer/domain/pm/schedule/calendar';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { logEvent } from '@/app-layer/events/audit';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ReviewRepository, type NewStep, type ReviewRoundRow, type ReviewStepRow } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';

import { recordAutomationEvent, recordWorkItemEvent } from './automation-events';
import { ringReviewCompleted, ringReviewRequested, ringReviewReturned, ringReviewStalled } from './bells';
import { keyOf } from './work-item-shared';
import { resolveWorkingCalendars } from './working-calendar';

/** What the item needs to look like for the engine: its gate row. */
export type ReviewItem = WorkItemGateRow;

/** The reasons a reviewer row is withdrawn (the CHECK `WorkItemReviewer_withdrawn`). */
export type WithdrawnReason = 'MEMBER_REMOVED' | 'STEP_ENDED' | 'REMOVED_BY_PERSON' | 'BECAME_ASSIGNEE' | 'NOT_ELIGIBLE';

/** The people to tell about a round's end or a stall: the assignee and whoever sent the round, each once. */
function ownersOf(item: { assigneeId: string | null }, round: { startedByUserId: string | null }): string[] {
    return [...new Set([item.assigneeId, round.startedByUserId].filter((u): u is string => Boolean(u)))];
}

/** Whom a step names: members, and recipient lists read when it opens. */
export interface NamedReviewers {
    memberIds: readonly string[];
    listIds: readonly string[];
}

export interface EligibleReviewers {
    /** The people who may be asked, each once: the members in the order named, then the lists' people. */
    userIds: string[];
    /** The list each person came from; `null` when named directly, a list's too. */
    via: Map<string, string | null>;
    /** Named people who may not be asked now, and why. */
    dropped: Array<{ userId: string; reason: 'NOT_ELIGIBLE' | 'BECAME_ASSIGNEE' }>;
}

/**
 * Who may be asked to review the item now: of the members named and the live
 * lists' people (`resolveListRecipients`: the workspace's lists and the item's
 * project's), the ACTIVE ones whose role in the module sees its work items,
 * never the item's assignee, never anyone excluded. A list's people who may
 * not be asked are left out; a member named who may not be is in `dropped`.
 * Their memberships are read `FOR KEY SHARE`: every
 * caller holds the item's row first, so a member's removal past its
 * membership lock is waited for and the person not asked, and one that comes
 * later withdraws the row again before its delete. A reviewer row has no key
 * to the membership to refuse it.
 */
export async function eligibleReviewers(
    db: PrismaTx,
    ctx: RequestContext,
    item: { projectId: string; assigneeId: string | null },
    named: NamedReviewers,
    excludeUserIds: readonly string[] = [],
): Promise<EligibleReviewers> {
    const memberIds = new Set(named.memberIds);
    const resolved = await resolveListRecipients(db, ctx, {
        listIds: named.listIds,
        projectId: item.projectId,
        alsoUserIds: [...memberIds],
        may: (p) => p.pm_work_items.view,
    });
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, item.projectId, resolved.userIds);
    const excluded = new Set(excludeUserIds);
    const userIds: string[] = [];
    const dropped: EligibleReviewers['dropped'] = [];
    for (const id of resolved.named) {
        const isAssignee = item.assigneeId !== null && id === item.assigneeId;
        if (active.has(id) && !isAssignee && !excluded.has(id)) userIds.push(id);
        else if (memberIds.has(id)) dropped.push({ userId: id, reason: isAssignee ? 'BECAME_ASSIGNEE' : 'NOT_ELIGIBLE' });
    }
    return { userIds, via: resolved.via, dropped };
}

/** The recipient lists a step names. */
const listIdsOf = (step: ReviewStepRow): string[] => step.lists.map((l) => l.recipientListId);

/**
 * Who a step not yet opened would ask now. A person withdrawn from it stays
 * withdrawn when one of its lists holds them too: their row is there already.
 */
export async function reviewersToAsk(
    db: PrismaTx,
    ctx: RequestContext,
    item: { projectId: string; assigneeId: string | null },
    step: ReviewStepRow,
    excludeUserIds: readonly string[] = [],
): Promise<EligibleReviewers> {
    const memberIds = step.reviewers.filter((r) => r.viaRecipientListId === null && r.withdrawnAt === null).map((r) => r.userId);
    const withdrawn = step.reviewers.filter((r) => r.withdrawnAt !== null).map((r) => r.userId);
    return eligibleReviewers(db, ctx, item, { memberIds, listIds: listIdsOf(step) }, [...excludeUserIds, ...withdrawn]);
}

/**
 * Open a PENDING step: withdraw named people who may no longer be asked, add
 * its lists' people, store its due day in working days from today, audit, and
 * ask its reviewers. With `refuseEmpty` (a round being sent) a step that resolves to
 * nobody is a 409 `NO_REVIEWERS`; otherwise it opens flagged and its owners
 * are told.
 */
export async function openStepInTx(
    db: PrismaTx,
    ctx: RequestContext,
    item: ReviewItem,
    round: Pick<ReviewRoundRow, 'id' | 'number' | 'startedByUserId'>,
    step: ReviewStepRow,
    now: Date,
    opts: { refuseEmpty: boolean; excludeUserIds?: readonly string[] },
): Promise<void> {
    const eligible = await reviewersToAsk(db, ctx, item, step, opts.excludeUserIds);
    if (eligible.userIds.length === 0 && opts.refuseEmpty) {
        throw new ConflictError(`Nobody can be asked to review at the step "${step.name}". Name a member who can see this project, or a recipient list that has some.`, {
            reason: 'NO_REVIEWERS',
            stepId: step.id,
        });
    }
    const already = new Map(step.reviewers.map((r) => [r.userId, r]));
    for (const reason of ['NOT_ELIGIBLE', 'BECAME_ASSIGNEE'] as const) {
        const ids = eligible.dropped.filter((d) => d.reason === reason).map((d) => already.get(d.userId)?.id).filter((x): x is string => Boolean(x));
        await ReviewRepository.withdrawReviewers(db, ctx, ids, reason, now);
    }
    const fromLists = eligible.userIds.filter((id) => !already.has(id));
    await ReviewRepository.addReviewers(db, ctx, step, fromLists.map((userId) => ({ userId, viaRecipientListId: eligible.via.get(userId) ?? null })));
    // Working days on the item's team's calendar, else the workspace's, and
    // "today" in that calendar's zone.
    // The day is stored: no later change to a calendar moves it.
    const calendar = (await resolveWorkingCalendars(db, ctx, [item.teamId])).forTeam(item.teamId);
    const dueOn = epochDayToDate(workingDaysAfter(calendar.compiled, todayIn(calendar.timeZone, todayClock(calendar.timeZone, now)), step.dueInWorkingDays));
    await ReviewRepository.openStep(db, ctx, step.id, now, dueOn);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_REVIEW_STEP_OPENED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Opened a review step of ${keyOf(item)}`,
        detailsJson: {
            category: 'custom',
            event: 'review_step_opened',
            roundId: round.id,
            roundNumber: round.number,
            stepId: step.id,
            reviewerIds: eligible.userIds,
            recipientListIds: listIdsOf(step),
            dropped: eligible.dropped,
            dueOn: dueOn.toISOString().slice(0, 10),
        },
        metadata: { roundId: round.id, stepId: step.id, reviewerCount: eligible.userIds.length },
    });
    if (eligible.userIds.length === 0) ringReviewStalled(db, ctx, item.id, step, ownersOf(item, round));
    else ringReviewRequested(db, ctx, item.id, step, eligible.userIds, round.startedByUserId);
}

/** The step definitions a new round copies: names, modes, days, named members and live lists, never a list's people. */
async function copiedSteps(db: PrismaTx, ctx: RequestContext, item: ReviewItem, round: ReviewRoundRow): Promise<NewStep[]> {
    const dropReasons = new Set(['MEMBER_REMOVED', 'REMOVED_BY_PERSON', 'BECAME_ASSIGNEE']);
    const wanted = round.steps.map((s) => ({
        step: s,
        members: [
            ...new Set(
                s.reviewers
                    .filter((r) => r.viaRecipientListId === null && !dropReasons.has(r.withdrawnReason ?? ''))
                    .map((r) => r.userId)
                    .filter((u) => u !== item.assigneeId),
            ),
        ],
    }));
    // `FOR KEY SHARE`, under the item's lock: a removal in flight is waited for.
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, item.projectId, [...new Set(wanted.flatMap((w) => w.members))]);
    return wanted.map((w, i) => ({
        position: i + 1,
        name: w.step.name,
        mode: w.step.mode as ReviewStepMode,
        dueInWorkingDays: w.step.dueInWorkingDays,
        memberIds: w.members.filter((u) => active.has(u)),
        recipientListIds: w.step.lists.filter((l) => l.list.archivedAt === null).map((l) => l.recipientListId),
    }));
}

/** A new PLANNED round with the same steps as `round` (after a Return or a withdrawal). */
async function planNextRound(db: PrismaTx, ctx: RequestContext, item: ReviewItem, round: ReviewRoundRow): Promise<string> {
    const steps = await copiedSteps(db, ctx, item, round);
    const next = await ReviewRepository.createRound(db, ctx, item.id, round.number + 1);
    await ReviewRepository.createSteps(db, ctx, { id: next.id, workItemId: item.id }, steps);
    return next.id;
}

/**
 * Waiting on once a round has completed or been returned: the
 * assignee, when there is one, the item is open and they are an ACTIVE
 * member; otherwise nobody. Audited as any waiting-on change, with the reason.
 */
async function waitOnAssigneeAfterRound(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, item: ReviewItem, reason: 'review_round_completed' | 'review_round_returned') {
    if (isClosedCategory(item.stateCategory) || !item.assigneeId || item.waitingOnUserId === item.assigneeId) return;
    // `FOR KEY SHARE`, under the item's lock: a removal in flight is waited for.
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, item.projectId, [item.assigneeId]);
    if (!active.has(item.assigneeId)) return;
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, item.id, undefined, { waitingOnUserId: item.assigneeId });
    if (count === 0) return;
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_WAITING_ON_CHANGED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Changed who ${keyOf(item)} waits on`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['waitingOnUserId'], summary: reason },
        metadata: { fromUserId: item.waitingOnUserId, toUserId: item.assigneeId, reason },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_WAITING_ON_CHANGED', item, { fromUserId: item.waitingOnUserId, toUserId: item.assigneeId });
}

/**
 * Clear waiting on as a round opens: the item now waits on
 * its open step's pending reviewers, read from their rows.
 */
export async function clearWaitingOnForRound(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, item: ReviewItem): Promise<void> {
    if (!item.waitingOnUserId) return;
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, item.id, undefined, { waitingOnUserId: null });
    if (count === 0) return;
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_WAITING_ON_CHANGED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Changed who ${keyOf(item)} waits on`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['waitingOnUserId'], summary: 'review_round_opened' },
        metadata: { fromUserId: item.waitingOnUserId, toUserId: null, reason: 'review_round_opened' },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_WAITING_ON_CHANGED', item, { fromUserId: item.waitingOnUserId, toUserId: null });
}

async function auditRoundEnded(
    db: PrismaTx,
    ctx: RequestContext,
    item: ReviewItem,
    round: { id: string; number: number },
    reason: 'COMPLETED' | 'RETURNED' | 'ITEM_CLOSED' | 'ITEM_DELETED' | 'WITHDRAWN_BY_PERSON',
    extra: Record<string, unknown> = {},
) {
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_REVIEW_ROUND_ENDED',
        entityType: 'WorkItem',
        entityId: item.id,
        details: `Review round ${round.number} of ${keyOf(item)} ended: ${reason}`,
        detailsJson: { category: 'custom', event: 'review_round_ended', roundId: round.id, roundNumber: round.number, reason, ...extra },
        metadata: { roundId: round.id, reason },
    });
    // A round's end by its own verdict is an automation event; a withdrawal, a
    // close and a delete are not (the item's own events say so).
    if (reason === 'COMPLETED' || reason === 'RETURNED') {
        recordAutomationEvent(db, ctx, {
            event: reason === 'COMPLETED' ? 'REVIEW_ROUND_COMPLETED' : 'REVIEW_ROUND_RETURNED',
            entityId: round.id,
            stableKey: `${round.id}:${reason}`,
            data: { projectId: item.projectId, workItemId: item.id, roundNumber: round.number },
        });
    }
}

/**
 * Decide an OPEN step from its rows, after a response, a withdrawal or an
 * added reviewer, and carry the round on: a Return ends the round and plans
 * the next; a completion opens the next PENDING step or completes the round.
 * Re-reads the round, so it sees the caller's writes.
 */
export async function settleStepInTx(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    item: ReviewItem,
    stepId: string,
    now: Date,
    opts: { excludeUserIds?: readonly string[] } = {},
): Promise<void> {
    const round = await ReviewRepository.liveRound(db, ctx, item.id);
    const step = round?.steps.find((s) => s.id === stepId);
    if (!round || round.status !== 'OPEN' || !step || step.status !== 'OPEN') return;
    const verdict = evaluateStep(step.mode, step.reviewers.map((r) => ({ outcome: r.outcome, withdrawn: r.withdrawnAt !== null })));
    if (verdict.verdict === 'OPEN') {
        if (verdict.noReviewersLeft) ringReviewStalled(db, ctx, item.id, step, ownersOf(item, round));
        return;
    }
    return endStepAndCarryOn(db, ctx, v, item, round, step, verdict.verdict, now, opts);
}

/** End a step (its pending reviewers withdrawn first) and carry the round on. */
async function endStepAndCarryOn(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    item: ReviewItem,
    round: ReviewRoundRow,
    step: ReviewStepRow,
    endedAs: 'COMPLETED' | 'RETURNED' | 'SKIPPED',
    now: Date,
    opts: { excludeUserIds?: readonly string[]; skipReason?: 'PERSON_SKIPPED' | 'NO_REVIEWERS_LEFT' } = {},
): Promise<void> {
    const pending = step.reviewers.filter((r) => r.outcome === null && r.withdrawnAt === null).map((r) => r.id);
    await ReviewRepository.withdrawReviewers(db, ctx, pending, 'STEP_ENDED', now);
    await ReviewRepository.endStep(db, ctx, step.id, {
        status: endedAs,
        endedAt: now,
        ...(endedAs === 'SKIPPED' ? { skippedByUserId: ctx.userId, skipReason: opts.skipReason ?? 'PERSON_SKIPPED' } : {}),
    });
    const next = afterStepEnds(endedAs, nextPendingStep(round.steps, step.position));
    const owners = ownersOf(item, round);
    if (next.kind === 'OPEN_NEXT') {
        const nextStep = round.steps.find((s) => s.id === next.stepId)!;
        await ReviewRepository.updateRound(db, ctx, round.id, undefined, {});
        return openStepInTx(db, ctx, item, round, nextStep, now, { refuseEmpty: false, excludeUserIds: opts.excludeUserIds });
    }
    if (next.kind === 'ROUND_RETURNED') {
        await ReviewRepository.withdrawPendingInRounds(db, ctx, [round.id], now);
        await ReviewRepository.withdrawLiveSteps(db, ctx, [round.id], now);
        await ReviewRepository.updateRound(db, ctx, round.id, undefined, { status: 'RETURNED', endReason: 'RETURNED', endedAt: now, endedByUserId: ctx.userId });
        const nextRoundId = await planNextRound(db, ctx, item, round);
        await auditRoundEnded(db, ctx, item, round, 'RETURNED', { stepId: step.id, nextRoundId });
        await waitOnAssigneeAfterRound(db, ctx, v, item, 'review_round_returned');
        ringReviewReturned(db, ctx, item.id, step, owners);
        return;
    }
    await ReviewRepository.updateRound(db, ctx, round.id, undefined, { status: 'COMPLETED', endReason: 'COMPLETED', endedAt: now, endedByUserId: ctx.userId });
    await auditRoundEnded(db, ctx, item, round, 'COMPLETED', { stepId: step.id });
    await waitOnAssigneeAfterRound(db, ctx, v, item, 'review_round_completed');
    ringReviewCompleted(db, ctx, item.id, round, owners);
}

/**
 * Skip a step: an OPEN step ends SKIPPED (its pending
 * reviewers withdrawn) and the round carries on; a PENDING step of an open
 * round ends SKIPPED and is passed over when its turn comes. Never a
 * response. The reason is `NO_REVIEWERS_LEFT` for an open step nobody is
 * left to answer ("closing a step whose reviewers left"), else
 * `PERSON_SKIPPED`.
 */
export async function skipStepInTx(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    item: ReviewItem,
    round: ReviewRoundRow,
    step: ReviewStepRow,
    now: Date,
): Promise<'PERSON_SKIPPED' | 'NO_REVIEWERS_LEFT'> {
    const asked = step.reviewers.filter((r) => r.withdrawnAt === null);
    const reason = step.status === 'OPEN' && asked.length === 0 ? 'NO_REVIEWERS_LEFT' : 'PERSON_SKIPPED';
    if (step.status === 'PENDING') {
        const pending = step.reviewers.filter((r) => r.outcome === null && r.withdrawnAt === null).map((r) => r.id);
        await ReviewRepository.withdrawReviewers(db, ctx, pending, 'STEP_ENDED', now);
        await ReviewRepository.endStep(db, ctx, step.id, { status: 'SKIPPED', endedAt: now, skippedByUserId: ctx.userId, skipReason: reason });
        await ReviewRepository.updateRound(db, ctx, round.id, undefined, {});
        return reason;
    }
    await endStepAndCarryOn(db, ctx, v, item, round, step, 'SKIPPED', now, { skipReason: reason });
    return reason;
}

/**
 * End some OPEN rounds unfinished: the item closed (`ITEM_CLOSED`) or was
 * deleted (`ITEM_DELETED`), or a person withdrew it. Their reviewers still
 * asked are withdrawn, then their live steps, then the rounds: nothing that
 * had ended is touched. Waiting on is not set (a closed item waits on nobody). A PLANNED round stays PLANNED.
 */
export async function withdrawRoundsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    rounds: ReadonlyArray<{ id: string; workItemId: string; number: number }>,
    reason: 'ITEM_CLOSED' | 'ITEM_DELETED' | 'WITHDRAWN_BY_PERSON',
    now: Date,
    items: ReadonlyMap<string, ReviewItem>,
): Promise<void> {
    if (rounds.length === 0) return;
    const ids = rounds.map((r) => r.id);
    await ReviewRepository.withdrawPendingInRounds(db, ctx, ids, now);
    await ReviewRepository.withdrawLiveSteps(db, ctx, ids, now);
    await ReviewRepository.endRounds(db, ctx, ids, { status: 'WITHDRAWN', endReason: reason, endedAt: now, endedByUserId: ctx.userId });
    for (const r of rounds) {
        const item = items.get(r.workItemId);
        if (item) await auditRoundEnded(db, ctx, item, r, reason);
    }
}

/**
 * Every state path into DONE or CANCELLED, and every delete, ends the item's
 * open round in the same transaction as the
 * move. A reopen or a restore does not reopen it. Called beside
 * `stateTransitionEffects` by each state path
 * (`tests/guards/pm-review-close-paths.test.ts` pins them).
 */
export async function endOpenRoundsOnClose(
    db: PrismaTx,
    ctx: RequestContext,
    workItemIds: readonly string[],
    reason: 'ITEM_CLOSED' | 'ITEM_DELETED',
    now: Date = new Date(),
): Promise<void> {
    if (workItemIds.length === 0) return;
    const rounds = await ReviewRepository.openRoundsOf(db, ctx, [...new Set(workItemIds)]);
    if (rounds.length === 0) return;
    // The ids come from a gated read (the caller's visible items, or their subtree).
    const items = await WorkItemRepository.findVisibleByIds(db, ctx, { kind: 'ALL' }, rounds.map((r) => r.workItemId));
    await withdrawRoundsInTx(db, ctx, rounds, reason, now, new Map(items.map((i) => [i.id, i])));
}

/**
 * A state's delete moves its items to another state: when that state is
 * closed, the moved items' open rounds end as any close ends them. Called
 * before the move, while the items are still in `stateId`.
 */
export async function endOpenRoundsInState(db: PrismaTx, ctx: RequestContext, stateId: string, now: Date = new Date()): Promise<void> {
    const rounds = await ReviewRepository.openRoundsInState(db, ctx, stateId);
    if (rounds.length === 0) return;
    const items = await WorkItemRepository.findVisibleByIds(db, ctx, { kind: 'ALL' }, rounds.map((r) => r.workItemId));
    await withdrawRoundsInTx(db, ctx, rounds, 'ITEM_CLOSED', now, new Map(items.map((i) => [i.id, i])));
}

/** Plan the next round after a person withdrew the open one (as after a Return). */
export async function planRoundAfterWithdrawal(db: PrismaTx, ctx: RequestContext, item: ReviewItem, round: ReviewRoundRow): Promise<string> {
    return planNextRound(db, ctx, item, round);
}

/**
 * Withdraw reviewer rows and settle the OPEN steps they were on (member
 * removal; an assignee change). The items are read once; each
 * affected step is settled with its item.
 */
async function withdrawRowsAndSettle(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    rows: ReadonlyArray<{ id: string; stepId: string; workItemId: string; step: { status: string } }>,
    reason: WithdrawnReason,
    now: Date,
    itemOverride: (item: ReviewItem) => ReviewItem,
    excludeUserIds: readonly string[],
): Promise<void> {
    if (rows.length === 0) return;
    // Every item a settle may write (waiting on), locked in id order before
    // the first write; a no-op where the caller locked them.
    await WorkItemRepository.lockForWrite(db, ctx, rows.map((r) => r.workItemId));
    await ReviewRepository.withdrawReviewers(db, ctx, rows.map((r) => r.id), reason, now);
    const openSteps = [...new Map(rows.filter((r) => r.step.status === 'OPEN').map((r) => [r.stepId, r.workItemId])).entries()];
    if (openSteps.length === 0) return;
    const items = new Map((await WorkItemRepository.findVisibleByIds(db, ctx, { kind: 'ALL' }, [...new Set(openSteps.map(([, w]) => w))])).map((i) => [i.id, i]));
    for (const [stepId, workItemId] of openSteps) {
        const item = items.get(workItemId);
        if (!item) continue;
        // guardrail-allow: n+1 — one settle per affected open step, bounded by a person's pending rows.
        await settleStepInTx(db, ctx, v, itemOverride(item), stepId, now, { excludeUserIds });
    }
}

/**
 * Member removal: the member's reviewer rows still
 * asked are withdrawn (`MEMBER_REMOVED`) before the membership goes, audited,
 * and each open step they were on is settled; a step left with nobody stays
 * open, flagged, never completed.
 */
export async function withdrawReviewerRowsOfUser(
    db: PrismaTx,
    ctx: RequestContext,
    userId: string,
    now: Date = new Date(),
): Promise<number> {
    const rows = await ReviewRepository.pendingRowsOf(db, ctx, userId);
    await withdrawRowsAndSettle(db, ctx, { kind: 'ALL' }, rows, 'MEMBER_REMOVED', now, (i) => i, [userId]);
    return rows.length;
}

/**
 * People who no longer see these items' project (8.4d): the same withdrawal, with
 * `NOT_ELIGIBLE` as its reason, which is what a person who may not be asked has.
 */
export async function withdrawReviewersWhoLostSight(db: PrismaTx, ctx: RequestContext, userIds: readonly string[], workItemIds: readonly string[], now: Date = new Date()): Promise<number> {
    const rows = await ReviewRepository.pendingRowsOf(db, ctx, userIds, workItemIds);
    await withdrawRowsAndSettle(db, ctx, { kind: 'ALL' }, rows, 'NOT_ELIGIBLE', now, (i) => i, userIds);
    return rows.length;
}

/**
 * When an item's assignee changes to a person who is a
 * reviewer still asked on its live round, their rows are withdrawn
 * (`BECAME_ASSIGNEE`), audited per item, and each open step is settled. A
 * person never reviews their own work.
 */
export async function withdrawNewAssigneeRows(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    items: readonly ReviewItem[],
    assigneeId: string | null,
    now: Date = new Date(),
): Promise<void> {
    if (!assigneeId || items.length === 0) return;
    const rows = await ReviewRepository.pendingRowsOf(db, ctx, assigneeId, items.map((i) => i.id));
    if (rows.length === 0) return;
    const byItem = new Map(items.map((i) => [i.id, i]));
    for (const workItemId of new Set(rows.map((r) => r.workItemId))) {
        const item = byItem.get(workItemId);
        if (!item) continue;
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEWER_WITHDRAWN',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Withdrew the new assignee of ${keyOf(item)} as a reviewer`,
            detailsJson: { category: 'custom', event: 'reviewer_withdrawn', userId: assigneeId, reason: 'BECAME_ASSIGNEE', stepIds: rows.filter((r) => r.workItemId === workItemId).map((r) => r.stepId) },
            metadata: { userId: assigneeId, reason: 'BECAME_ASSIGNEE' },
        });
    }
    return withdrawRowsAndSettle(db, ctx, v, rows, 'BECAME_ASSIGNEE', now, (i) => ({ ...i, assigneeId }), []);
}

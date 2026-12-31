/**
 * Review steps on a work item (Islestone modules A13a, A13e and A36b; Islestone's
 * `usecases/review.ts`, its ADR 0009 and owner decisions 148 to 165, same
 * licensor): read an item's rounds, edit the steps not yet opened, send a
 * round, respond (and change a response while its step is open), skip a step,
 * add or remove a reviewer, and withdraw a round. Not Platform's reviews of
 * evidence, policies or access: those are records of their own.
 *
 * Every write locks the item first (`WorkItemRepository.lockForWrite`), so
 * two responses, a response and a skip, a response and an edit, or a send and
 * a waiting-on write queue on it; it runs in one transaction with its audit
 * entries, and its bells are written after the commit (`./bells.ts`). The
 * in-transaction core is `./work-item-review-engine.ts`.
 *
 * Keys: the routes carry `pm_work_items.view` (read, respond) or
 * `pm_work_items.edit` (everything else); past the key, a refusal decided here
 * (a person responding who is not named, the item's assignee responding, a
 * member skipping without standing) writes the same `AUTHZ_DENIED` entry
 * (`refusePm`), then a 403.
 *
 * A step names members, recipient lists or both; a list's people are asked
 * when the step opens. A round sent, completed or returned is an automation
 * event (A35a), and a rule may add one step a round (`appendWorkItemReviewStep`).
 */
import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { isOwnWork, reviewAffordances, reviewStandingBasis, type ReviewAffordances } from '@/app-layer/policies/pm/review';
import { assertCanEditWorkItems, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import { ReviewRepository, type NewStep, type ReviewRoundRow, type ReviewStepRow } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { WorkItemReviewStepInput } from '@/app-layer/schemas/pm/review.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { recordAutomationEvent } from './automation-events';
import { ringReviewRequested, ringWatchers } from './bells';
import { refuseForSeat } from './person-refusal';
import { refusePm } from './policy';
import {
    clearWaitingOnForRound,
    eligibleReviewers,
    openStepInTx,
    planRoundAfterWithdrawal,
    reviewersToAsk,
    settleStepInTx,
    skipStepInTx,
    withdrawRoundsInTx,
    type ReviewItem,
} from './work-item-review-engine';
import { assertProjectWritable, dateOnly, keyOf, loadVisibleItem, loadWritableItem, preconditionRequired } from './work-item-shared';

// ─── The response shape ─────────────────────────────────────────────────────

function reviewerDto(r: ReviewStepRow['reviewers'][number]) {
    return {
        userId: r.userId,
        viaRecipientListId: r.viaRecipientListId,
        outcome: r.outcome,
        respondedAt: r.respondedAt?.toISOString() ?? null,
        responseText: r.responseText,
        itemVersionAt: r.itemVersionAt,
        withdrawnAt: r.withdrawnAt?.toISOString() ?? null,
        withdrawnReason: r.withdrawnReason,
    };
}

function stepDto(s: ReviewStepRow) {
    const asked = s.reviewers.filter((r) => r.withdrawnAt === null);
    return {
        id: s.id,
        position: s.position,
        name: s.name,
        mode: s.mode,
        dueInWorkingDays: s.dueInWorkingDays,
        status: s.status,
        openedAt: s.openedAt?.toISOString() ?? null,
        dueOn: dateOnly(s.dueOn),
        endedAt: s.endedAt?.toISOString() ?? null,
        skippedByUserId: s.skippedByUserId,
        skipReason: s.skipReason,
        lists: s.lists.map((l) => ({ id: l.recipientListId, name: l.list.name, archived: l.list.archivedAt !== null })),
        reviewers: s.reviewers.map(reviewerDto),
        pendingUserIds: asked.filter((r) => r.outcome === null).map((r) => r.userId),
        /** Open with nobody still asked: flagged, never completed. */
        noReviewersLeft: s.status === 'OPEN' && asked.length === 0,
    };
}

function roundDto(r: ReviewRoundRow) {
    return {
        id: r.id,
        number: r.number,
        status: r.status,
        version: r.version,
        startedAt: r.startedAt?.toISOString() ?? null,
        startedByUserId: r.startedByUserId,
        endedAt: r.endedAt?.toISOString() ?? null,
        endedByUserId: r.endedByUserId,
        endReason: r.endReason,
        steps: r.steps.map(stepDto),
    };
}

export type ReviewRoundDto = ReturnType<typeof roundDto>;

/** The answer of the read and of every write. */
export interface WorkItemReviewDto {
    workItemId: string;
    itemVersion: number;
    /** Newest first; the live (PLANNED or OPEN) round, when there is one, is first. */
    rounds: ReviewRoundDto[];
    /** While a round is open, whom the item waits on: its open step's reviewers still to respond. */
    waitingOnReviewerIds: string[];
    viewer: ReviewAffordances;
}

function toReviewDto(ctx: RequestContext, item: ReviewItem, rounds: ReviewRoundRow[]): WorkItemReviewDto {
    const live = rounds.find((r) => r.status === 'PLANNED' || r.status === 'OPEN') ?? null;
    const latest = live ?? rounds[0] ?? null;
    const openStep = live?.steps.find((s) => s.status === 'OPEN') ?? null;
    return {
        workItemId: item.id,
        itemVersion: item.version,
        rounds: rounds.map(roundDto),
        waitingOnReviewerIds: openStep && live?.status === 'OPEN' ? stepDto(openStep).pendingUserIds : [],
        viewer: reviewAffordances(
            ctx,
            { assigneeId: item.assigneeId, closed: isClosedCategory(item.stateCategory), projectArchived: item.project.archivedAt !== null },
            latest
                ? {
                      status: latest.status,
                      startedByUserId: latest.startedByUserId,
                      stepCount: latest.steps.length,
                      openStep: openStep
                          ? { id: openStep.id, namesViewer: openStep.reviewers.some((r) => r.userId === ctx.userId && r.withdrawnAt === null) }
                          : null,
                  }
                : null,
        ),
    };
}

/** An item's review: its rounds, newest first, and what the viewer may do (`pm_work_items.view`). */
export async function getWorkItemReview(ctx: RequestContext, workItemId: string): Promise<WorkItemReviewDto> {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadVisibleItem(db, ctx, v, workItemId);
        return toReviewDto(ctx, item, await ReviewRepository.listRounds(db, ctx, workItemId));
    });
}

// ─── Shared gates ───────────────────────────────────────────────────────────

interface Locked {
    v: ProjectVisibility;
    item: ReviewItem;
    round: ReviewRoundRow | null;
}

/** The writable item, locked, and its live round. */
async function lockForReview(db: PrismaTx, ctx: RequestContext, workItemId: string): Promise<Locked> {
    const v = await visibleProjects(ctx, db);
    await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
    const item = await loadWritableItem(db, ctx, v, workItemId);
    return { v, item, round: await ReviewRepository.liveRound(db, ctx, workItemId) };
}

function roundChanged(round: ReviewRoundRow): ConflictError {
    return new ConflictError('The review changed since you read it.', { reason: 'VERSION_CONFLICT', version: round.version });
}

function assertRoundVersion(round: ReviewRoundRow, expectedVersion: number | undefined) {
    if (expectedVersion !== undefined && expectedVersion !== round.version) throw roundChanged(round);
}

/** The step of the item's live round; a step of an ended round is a 409 (the stale-decision refusal), any other a 404. */
async function stepOf(db: PrismaTx, ctx: RequestContext, workItemId: string, round: ReviewRoundRow | null, stepId: string): Promise<ReviewStepRow> {
    const step = round?.steps.find((s) => s.id === stepId);
    if (step) return step;
    if (await ReviewRepository.stepOfItemExists(db, ctx, workItemId, stepId)) {
        throw new ConflictError('This review step has ended.', { reason: 'REVIEW_STEP_NOT_OPEN' });
    }
    throw notFound('Review step not found');
}

// ─── Edit the steps not yet opened ──────────────────────────────────────────

/**
 * Check and clean the steps a person sends: names, people who may be asked, and live lists of the workspace or the
 * item's project. Whoever the steps named `before` stays, also when they may not be chosen any more (8.1d): every
 * save sends all the steps, and each is asked again as its step opens.
 */
async function cleanSteps(db: PrismaTx, ctx: RequestContext, item: ReviewItem, input: readonly WorkItemReviewStepInput[], firstPosition: number, before: ReadonlySet<string> = new Set()): Promise<NewStep[]> {
    const out: NewStep[] = [];
    const lists = await RecipientListRepository.byIds(db, ctx, [...new Set(input.flatMap((s) => s.recipientListIds))]);
    const allMembers = [...new Set(input.flatMap((s) => s.memberIds))];
    if (item.assigneeId && allMembers.includes(item.assigneeId)) {
        throw badRequest("The work item's assignee cannot review it: a person does not review their own work.", { reason: 'REVIEWER_IS_ASSIGNEE', userId: item.assigneeId });
    }
    const eligible = await eligibleReviewers(db, ctx, item, { memberIds: allMembers, listIds: [] });
    const dropped = eligible.dropped.map((d) => d.userId);
    const staying = await PmMemberRepository.lockMembers(db, ctx, dropped.filter((id) => before.has(id)));
    const notEligible = dropped.filter((id) => !staying.has(id));
    if (notEligible.length > 0) {
        await refuseForSeat(db, ctx, notEligible, { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: notEligible });
        throw badRequest('A reviewer must be an active member who can see this project.', { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: notEligible });
    }
    input.forEach((s, i) => {
        const name = sanitizePlainText(s.name).trim();
        if (!name || name.length > REVIEW_LIMITS.stepNameMax) {
            throw badRequest(`A review step needs a name of 1 to ${REVIEW_LIMITS.stepNameMax} characters.`, { reason: 'STEP_NAME_INVALID', index: i });
        }
        const memberIds = [...new Set(s.memberIds)];
        const recipientListIds = [...new Set(s.recipientListIds)];
        const unusable = recipientListIds.find((id) => {
            const list = lists.get(id);
            return !list || list.archivedAt !== null || (list.projectId !== null && list.projectId !== item.projectId);
        });
        if (unusable !== undefined) {
            throw badRequest("A recipient list must be live, and the workspace's or this project's.", { reason: 'RECIPIENT_LIST_NOT_USABLE', recipientListId: unusable, index: i });
        }
        if (memberIds.length === 0 && recipientListIds.length === 0) {
            throw badRequest(`The step "${name}" names nobody: name a member or a recipient list.`, { reason: 'STEP_HAS_NO_REVIEWERS', index: i });
        }
        out.push({ position: firstPosition + i, name, mode: s.mode, dueInWorkingDays: s.dueInWorkingDays, memberIds, recipientListIds });
    });
    return out;
}

/**
 * Replace the steps not yet opened (`pm_work_items.edit`): every
 * step of a planned round (one is created when the item has none), or the
 * steps after the open one of an open round. `If-Match` names the round's
 * version and is required when the item has a live round (428). Audited
 * `WORK_ITEM_REVIEW_STEPS_CHANGED` with ids and counts, never a name.
 */
export async function setWorkItemReviewSteps(ctx: RequestContext, workItemId: string, input: { steps: readonly WorkItemReviewStepInput[] }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { item, round } = await lockForReview(db, ctx, workItemId);
        if (round) {
            if (expectedVersion === undefined) throw preconditionRequired();
            assertRoundVersion(round, expectedVersion);
        }
        const kept = round ? round.steps.filter((s) => s.status !== 'PENDING') : [];
        const lastKept = kept.reduce((m, s) => Math.max(m, s.position), 0);
        if (kept.length + input.steps.length > REVIEW_LIMITS.maxSteps) {
            throw badRequest(`A round has at most ${REVIEW_LIMITS.maxSteps} steps.`, { reason: 'TOO_MANY_STEPS' });
        }
        const named = (round?.steps ?? []).filter((s) => s.status === 'PENDING').flatMap((s) => s.reviewers.filter((r) => r.withdrawnAt === null).map((r) => r.userId));
        const steps = await cleanSteps(db, ctx, item, input.steps, lastKept + 1, new Set(named));
        let target = round;
        if (!target) {
            if (steps.length === 0) return;
            const number = (await ReviewRepository.lastRoundNumber(db, ctx, workItemId)) + 1;
            await ReviewRepository.createRound(db, ctx, workItemId, number);
            target = (await ReviewRepository.liveRound(db, ctx, workItemId))!;
        }
        const pending = target.steps.filter((s) => s.status === 'PENDING').map((s) => s.id);
        await ReviewRepository.deletePendingSteps(db, ctx, target.id, pending);
        await ReviewRepository.createSteps(db, ctx, { id: target.id, workItemId }, steps);
        if (round) {
            const count = await ReviewRepository.updateRound(db, ctx, round.id, expectedVersion, {});
            if (count === 0) throw roundChanged(round);
        }
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEW_STEPS_CHANGED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Changed the review steps of ${keyOf(item)}`,
            detailsJson: {
                category: 'custom',
                event: 'review_steps_changed',
                roundId: target.id,
                removedStepIds: pending,
                stepCount: steps.length,
                memberIds: [...new Set(steps.flatMap((s) => s.memberIds))],
                recipientListIds: [...new Set(steps.flatMap((s) => s.recipientListIds))],
            },
            metadata: { roundId: target.id, stepCount: steps.length },
        });
    });
    return getWorkItemReview(ctx, workItemId);
}

/** Whether a rule has added its step to a round, and the record that it has, both in the step's transaction (Islestone's decision 627). */
export interface AppendStepOnce {
    alreadyAdded(db: PrismaTx, roundId: string): Promise<boolean>;
    record(db: PrismaTx, roundId: string): Promise<void>;
}

/**
 * Add one step after every step of the item's live round, or as the first of a
 * new planned round when it has none (A36b, an automation rule's "Add review
 * step"). It replaces no step and opens none: on an open round it waits for the
 * steps before it. Refused on a closed item (`ITEM_CLOSED`) and past the round's
 * most (`TOO_MANY_STEPS`), and checked as the editor's steps are. The caller acts
 * on the round as the lock finds it, so it names no version. Audited as a change
 * of the steps, with `appended`.
 */
export async function appendWorkItemReviewStep(
    ctx: RequestContext,
    workItemId: string,
    input: WorkItemReviewStepInput,
    once: AppendStepOnce,
): Promise<{ added: boolean; roundId: string; position: number | null }> {
    await assertCanEditWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        const { item, round } = await lockForReview(db, ctx, workItemId);
        if (isClosedCategory(item.stateCategory)) throw new ConflictError('A closed work item gets no review step.', { reason: 'ITEM_CLOSED' });
        if (round && (await once.alreadyAdded(db, round.id))) return { added: false, roundId: round.id, position: null };
        const existing = round?.steps ?? [];
        if (existing.length + 1 > REVIEW_LIMITS.maxSteps) throw badRequest(`A round has at most ${REVIEW_LIMITS.maxSteps} steps.`, { reason: 'TOO_MANY_STEPS' });
        const position = existing.reduce((m, s) => Math.max(m, s.position), 0) + 1;
        const steps = await cleanSteps(db, ctx, item, [input], position);
        if (!round) await ReviewRepository.createRound(db, ctx, workItemId, (await ReviewRepository.lastRoundNumber(db, ctx, workItemId)) + 1);
        const target = round ?? (await ReviewRepository.liveRound(db, ctx, workItemId))!;
        await ReviewRepository.createSteps(db, ctx, { id: target.id, workItemId }, steps);
        if (round && (await ReviewRepository.updateRound(db, ctx, round.id, round.version, {})) === 0) throw roundChanged(round);
        await once.record(db, target.id);
        const { memberIds, recipientListIds } = steps[0]!;
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEW_STEPS_CHANGED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Added a review step to ${keyOf(item)}`,
            detailsJson: { category: 'custom', event: 'review_steps_changed', roundId: target.id, removedStepIds: [], appended: true, stepCount: 1, memberIds, recipientListIds },
            metadata: { roundId: target.id, stepCount: 1, appended: true },
        });
        return { added: true, roundId: target.id, position };
    });
}

// ─── Send for review ────────────────────────────────────────────────────────

/**
 * Open the planned round (`pm_work_items.edit`): it opens its first step and the
 * item now waits on that step's reviewers (the waiting-on column
 * is cleared). Refused on a closed item (`ITEM_CLOSED`), for a round
 * with no steps (`NO_STEPS`), and when any step resolves to nobody now
 * (`NO_REVIEWERS`): zero is never complete.
 */
export async function sendWorkItemReview(ctx: RequestContext, workItemId: string, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { v, item, round } = await lockForReview(db, ctx, workItemId);
        if (!round || round.status !== 'PLANNED') {
            throw new ConflictError('There is no planned review round to send.', { reason: round ? 'REVIEW_ROUND_OPEN' : 'NO_STEPS' });
        }
        assertRoundVersion(round, expectedVersion);
        if (isClosedCategory(item.stateCategory)) throw new ConflictError('A closed work item is not sent for review. Reopen it first.', { reason: 'ITEM_CLOSED' });
        if (round.steps.length === 0) throw new ConflictError('Add a review step before sending the round.', { reason: 'NO_STEPS' });
        // Every step must have somebody to ask now; the first is opened below.
        for (const step of round.steps.slice(1)) {
            // guardrail-allow: n+1 — at most maxSteps steps, each resolved once.
            const e = await reviewersToAsk(db, ctx, item, step);
            if (e.userIds.length === 0) {
                throw new ConflictError(`Nobody can be asked to review at the step "${step.name}".`, { reason: 'NO_REVIEWERS', stepId: step.id });
            }
        }
        const now = new Date();
        const count = await ReviewRepository.updateRound(db, ctx, round.id, expectedVersion, { status: 'OPEN', startedAt: now, startedByUserId: ctx.userId });
        if (count === 0) throw roundChanged(round);
        await clearWaitingOnForRound(db, ctx, v, item);
        const started = { ...round, status: 'OPEN' as const, startedByUserId: ctx.userId };
        await openStepInTx(db, ctx, item, started, round.steps[0]!, now, { refuseEmpty: true });
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEW_ROUND_STARTED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Sent ${keyOf(item)} for review (round ${round.number})`,
            detailsJson: { category: 'custom', event: 'review_round_started', roundId: round.id, roundNumber: round.number, stepCount: round.steps.length },
            metadata: { roundId: round.id },
        });
        recordAutomationEvent(db, ctx, { event: 'REVIEW_ROUND_SENT', entityId: round.id, stableKey: `${round.id}:SENT`, data: { projectId: item.projectId, workItemId, roundNumber: round.number } });
    });
    return getWorkItemReview(ctx, workItemId);
}

// ─── Respond ────────────────────────────────────────────────────────────────

/**
 * A reviewer's response to the open step, or a change to it while the step
 * is open. Only the person named, acting as themselves (`isPersonContext`),
 * never the item's assignee. The row is claimed with one `updateMany` naming
 * what was read (`REVIEW_RESPONSE_TAKEN` on a lost race); a step that is no
 * longer open is a 409 (`REVIEW_STEP_NOT_OPEN`). The response records the
 * item's version. Then the step is decided: a Return returns it at once and
 * the round with it; a completion opens the next step or completes the round.
 * Audited `WORK_ITEM_REVIEW_RESPONDED` or `_RESPONSE_CHANGED` with ids
 * and the outcome, never the text.
 */
export async function respondToReviewStep(
    ctx: RequestContext,
    workItemId: string,
    stepId: string,
    input: { outcome: 'SIGNED_OFF' | 'RETURNED'; text?: string | null },
) {
    await assertCanReadWorkItems(ctx, workItemId);
    if (!isPersonContext(ctx)) {
        throw forbidden('A review step is answered by the signed-in person, not by an API key, an agent or an automation.', { reason: 'NOT_A_PERSON' });
    }
    const text = input.text ? sanitizePlainText(input.text).trim() : '';
    if (input.outcome === 'RETURNED' && !text) {
        throw badRequest('Say why you are returning it: the text is required to Return.', { reason: 'RETURN_NEEDS_TEXT' });
    }
    if (text.length > REVIEW_LIMITS.responseTextMax) {
        throw badRequest(`A response's text is at most ${REVIEW_LIMITS.responseTextMax} characters.`, { reason: 'RESPONSE_TOO_LONG' });
    }
    await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await WorkItemRepository.lockForWrite(db, ctx, [workItemId]);
        const item = await loadVisibleItem(db, ctx, v, workItemId);
        assertProjectWritable(item.project);
        const round = await ReviewRepository.liveRound(db, ctx, workItemId);
        const ended = !round || round.status !== 'OPEN';
        const step = round?.steps.find((s) => s.id === stepId);
        const mine = step?.reviewers.find((r) => r.userId === ctx.userId && r.withdrawnAt === null);
        if (isOwnWork(ctx.userId, item)) {
            await refusePm(ctx, 'WorkItem', workItemId, 'REVIEWER_IS_ASSIGNEE', "You are this work item's assignee: a person does not review their own work.");
        }
        if (!step && !(await ReviewRepository.stepOfItemExists(db, ctx, workItemId, stepId))) throw notFound('Review step not found');
        if (ended || !step || step.status !== 'OPEN') {
            throw new ConflictError('This review step is not open any more.', { reason: 'REVIEW_STEP_NOT_OPEN' });
        }
        if (!mine) {
            await refusePm(ctx, 'WorkItem', workItemId, 'REVIEWER_NOT_NAMED', 'Only a reviewer named on this step may respond to it.');
        }
        const reviewer = mine!;
        const changing = reviewer.outcome !== null;
        if (changing && reviewer.outcome === input.outcome && (reviewer.responseText ?? '') === text) return;
        const now = new Date();
        const count = await ReviewRepository.recordResponse(db, ctx, reviewer.id, reviewer.outcome, {
            outcome: input.outcome,
            responseText: text || null,
            itemVersionAt: item.version,
            respondedAt: now,
        });
        if (count === 0) throw new ConflictError('Your response was recorded by another request.', { reason: 'REVIEW_RESPONSE_TAKEN' });
        await ReviewRepository.updateRound(db, ctx, round!.id, undefined, {});
        await logEvent(db, ctx, {
            action: changing ? 'WORK_ITEM_REVIEW_RESPONSE_CHANGED' : 'WORK_ITEM_REVIEW_RESPONDED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `${changing ? 'Changed a response to' : 'Responded to'} a review step of ${keyOf(item)}: ${input.outcome}`,
            detailsJson: {
                category: 'custom',
                event: changing ? 'review_response_changed' : 'review_responded',
                roundId: round!.id,
                stepId,
                outcome: input.outcome,
                previousOutcome: reviewer.outcome,
                itemVersionAt: item.version,
                hasText: Boolean(text),
            },
            metadata: { roundId: round!.id, stepId, outcome: input.outcome },
        });
        await settleStepInTx(db, ctx, v, item, stepId, now);
        ringWatchers(db, ctx, workItemId, 'reviewed', watchPhrase(input.outcome === 'SIGNED_OFF' ? 'reviewSignedOff' : 'reviewReturned'), {
            eventId: `${stepId}:${input.outcome}:${now.getTime()}`,
        });
    });
    return getWorkItemReview(ctx, workItemId);
}

// ─── Skip, remove a reviewer ────────────────────────────────────────────────

async function assertStanding(ctx: RequestContext, item: ReviewItem, round: ReviewRoundRow) {
    if (!reviewStandingBasis(ctx, item, round)) {
        await refusePm(ctx, 'WorkItem', item.id, 'REVIEW_STANDING_REQUIRED', "Only the work item's assignee, whoever sent the round, or an admin may do this.");
    }
}

/**
 * Skip an open or pending step of the open round: the
 * assignee, whoever sent the round, or an admin; anyone else is refused and
 * audited. An open step nobody is left to answer is closed with reason
 * `NO_REVIEWERS_LEFT`. Audited `WORK_ITEM_REVIEW_STEP_SKIPPED`.
 */
export async function skipReviewStep(ctx: RequestContext, workItemId: string, stepId: string, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { v, item, round } = await lockForReview(db, ctx, workItemId);
        const step = await stepOf(db, ctx, workItemId, round, stepId);
        if (round!.status !== 'OPEN' || (step.status !== 'OPEN' && step.status !== 'PENDING')) {
            throw new ConflictError('Only a step of an open round that has not ended is skipped.', { reason: 'REVIEW_STEP_NOT_OPEN' });
        }
        await assertStanding(ctx, item, round!);
        assertRoundVersion(round!, expectedVersion);
        const reason = await skipStepInTx(db, ctx, v, item, round!, step, new Date());
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEW_STEP_SKIPPED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Skipped a review step of ${keyOf(item)}`,
            detailsJson: { category: 'custom', event: 'review_step_skipped', roundId: round!.id, stepId, reason, basis: reviewStandingBasis(ctx, item, round) },
            metadata: { roundId: round!.id, stepId, reason },
        });
    });
    return getWorkItemReview(ctx, workItemId);
}

/**
 * Add one person to a step of the live round that has not ended
 * (`pm_work_items.edit`): an active member who sees the project, never the
 * assignee. On an open step they are asked at once.
 */
export async function addReviewStepReviewer(ctx: RequestContext, workItemId: string, stepId: string, input: { userId: string }) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { item, round } = await lockForReview(db, ctx, workItemId);
        const step = await stepOf(db, ctx, workItemId, round, stepId);
        if (step.status !== 'OPEN' && step.status !== 'PENDING') {
            throw new ConflictError('This review step has ended.', { reason: 'REVIEW_STEP_NOT_OPEN' });
        }
        if (isOwnWork(input.userId, item)) {
            throw badRequest("The work item's assignee cannot review it: a person does not review their own work.", { reason: 'REVIEWER_IS_ASSIGNEE', userId: input.userId });
        }
        const existing = step.reviewers.find((r) => r.userId === input.userId);
        if (existing?.withdrawnAt) throw new ConflictError('This person was withdrawn from this step.', { reason: 'REVIEWER_WITHDRAWN' });
        if (existing) throw new ConflictError('This person is already a reviewer of this step.', { reason: 'ALREADY_REVIEWER' });
        const eligible = await eligibleReviewers(db, ctx, item, { memberIds: [input.userId], listIds: [] });
        if (eligible.userIds.length === 0) {
            await refuseForSeat(db, ctx, [input.userId], { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: [input.userId] });
            throw badRequest('A reviewer must be an active member who can see this project.', { reason: 'REVIEWER_NOT_ELIGIBLE', userIds: [input.userId] });
        }
        await ReviewRepository.addReviewers(db, ctx, step, [{ userId: input.userId, viaRecipientListId: null }]);
        await ReviewRepository.updateRound(db, ctx, round!.id, undefined, {});
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEWERS_CHANGED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Added a reviewer to ${keyOf(item)}`,
            detailsJson: { category: 'custom', event: 'reviewer_added', roundId: round!.id, stepId, userId: input.userId },
            metadata: { roundId: round!.id, stepId, userId: input.userId },
        });
        if (step.status === 'OPEN') ringReviewRequested(db, ctx, workItemId, step, [input.userId], ctx.userId);
    });
    return getWorkItemReview(ctx, workItemId);
}

/**
 * Withdraw a pending reviewer (`REMOVED_BY_PERSON`), never delete them: on a
 * step not yet opened under `pm_work_items.edit`; on an open step only with
 * standing, since it can complete the step. The step is then
 * decided again.
 */
export async function removeReviewStepReviewer(ctx: RequestContext, workItemId: string, stepId: string, userId: string) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { v, item, round } = await lockForReview(db, ctx, workItemId);
        const step = await stepOf(db, ctx, workItemId, round, stepId);
        if (step.status !== 'OPEN' && step.status !== 'PENDING') {
            throw new ConflictError('This review step has ended.', { reason: 'REVIEW_STEP_NOT_OPEN' });
        }
        const row = step.reviewers.find((r) => r.userId === userId && r.withdrawnAt === null);
        if (!row) throw notFound('Reviewer not found');
        if (row.outcome !== null) throw new ConflictError('This reviewer has responded; a response is never removed.', { reason: 'REVIEWER_RESPONDED' });
        if (step.status === 'OPEN') await assertStanding(ctx, item, round!);
        const now = new Date();
        await ReviewRepository.withdrawReviewers(db, ctx, [row.id], 'REMOVED_BY_PERSON', now);
        await ReviewRepository.updateRound(db, ctx, round!.id, undefined, {});
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_REVIEWERS_CHANGED',
            entityType: 'WorkItem',
            entityId: workItemId,
            details: `Removed a reviewer from ${keyOf(item)}`,
            detailsJson: { category: 'custom', event: 'reviewer_removed', roundId: round!.id, stepId, userId },
            metadata: { roundId: round!.id, stepId, userId },
        });
        if (step.status === 'OPEN') await settleStepInTx(db, ctx, v, item, stepId, now);
    });
    return getWorkItemReview(ctx, workItemId);
}

// ─── Withdraw a round ───────────────────────────────────────────────────────

/**
 * End the open round unfinished (`pm_work_items.edit`): its steps and responses
 * stay as they were, read-only, and a new planned round with the same steps
 * follows, waiting to be sent. Waiting on is not set.
 */
export async function withdrawWorkItemReview(ctx: RequestContext, workItemId: string, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, workItemId);
    await runInPmContext(ctx, async (db) => {
        const { item, round } = await lockForReview(db, ctx, workItemId);
        if (!round || round.status !== 'OPEN') throw new ConflictError('There is no open review round.', { reason: 'REVIEW_ROUND_NOT_OPEN' });
        assertRoundVersion(round, expectedVersion);
        await withdrawRoundsInTx(db, ctx, [round], 'WITHDRAWN_BY_PERSON', new Date(), new Map([[item.id, item]]));
        await planRoundAfterWithdrawal(db, ctx, item, round);
    });
    return getWorkItemReview(ctx, workItemId);
}

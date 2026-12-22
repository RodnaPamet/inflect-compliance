/**
 * A work item's marked answer (Islestone module A10c; Islestone's
 * `usecases/work-item-answer.ts`, its ADR 0002 §15 and owner decisions 113 to
 * 118, same licensor).
 *
 *   - **Mark** names one live comment of the item as its answer. A person
 *     does it, never an API key, an agent or a job (`isPersonContext`), under
 *     `pm_work_items.edit`, and only where the item's type shows the answer (a
 *     hidden answer is the field set's 400 `FIELD_HIDDEN`). An open item moves
 *     to a Done state in the same versioned write (`planAnswerMark`), through
 *     `stateTransitionEffects`, so waiting on is cleared and the transition
 *     trigger records the move; a closed item keeps its state.
 *   - **Clear** removes the pointer only: the state stays, and clearing never
 *     reopens.
 *
 * Both are single-field changes: `If-Match` optional, the version increases.
 * Audited inside the transaction (`WORK_ITEM_ANSWER_MARKED` and
 * `WORK_ITEM_ANSWER_CLEARED`, naming the comment's id, never its text, then
 * the state change's own entry). The item's row is locked before it is read,
 * as a comment's edit and delete do, so a comment is never marked while it is
 * being deleted.
 *
 * The watchers hear that the item was answered, and that an answer was
 * cleared (A12b). A state the mark moves the item to is an automation event
 * (A35a); the mark itself is none, as in Islestone.
 */
import { logEvent } from '@/app-layer/events/audit';
import { planAnswerMark } from '@/app-layer/domain/pm/work-item-answer';
import { checkWorkflowStateTransition, formatStateTransitionError, stateTransitionEffects } from '@/app-layer/domain/pm/workflow-state';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext } from '@/lib/pm/db-context';

import { ringWatchers } from './bells';
import { assertFieldWrite } from './field-set';
import { applyStateAudit, readWorkItem } from './work-item';
import { assertReviewAllowsDone } from './work-item-review-defaults';
import { endOpenRoundsOnClose } from './work-item-review-engine';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

/** 403 `NOT_A_PERSON`: an answer is a person's word. */
function assertPerson(ctx: RequestContext): void {
    if (!isPersonContext(ctx)) {
        throw forbidden('An answer is marked and cleared by the signed-in person, not by an API key, an agent or an automation.', { reason: 'NOT_A_PERSON' });
    }
}

export async function markWorkItemAnswer(ctx: RequestContext, id: string, input: { commentId: string; stateId?: string | null }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    assertPerson(ctx);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await WorkItemRepository.lockForWrite(db, ctx, [id]);
        const item = await loadWritableItem(db, ctx, v, id);
        // Only where the type's field set shows the answer.
        await assertFieldWrite(db, ctx, item, { answerCommentId: input.commentId });
        const comment = await CommentRepository.get(db, ctx, item.id, input.commentId);
        if (!comment) throw notFound('Comment not found');
        if (item.answerCommentId === comment.id) return readWorkItem(db, ctx, v, id);

        const states = await TeamRepository.listStates(db, ctx, item.teamId, { includeArchived: true });
        const plan = planAnswerMark(item, states, input.stateId);
        if (plan.kind === 'refused') {
            if (plan.reason === 'NO_DONE_STATE') {
                throw new ConflictError("The team's workflow has no live Done state to move the answered item to.", { reason: 'NO_DONE_STATE' });
            }
            throw badRequest("Choose a live Done state of the item's team.", { reason: 'NOT_A_DONE_STATE' });
        }
        const move = plan.kind === 'move' ? { from: states.find((s) => s.id === item.stateId)!, to: plan.to } : null;
        if (move) {
            const err = checkWorkflowStateTransition(move.from, move.to);
            if (err) throw badRequest(formatStateTransitionError(err), { reason: err.kind });
            // The type may require its review to finish before Done (A13b): the mark is refused whole.
            await assertReviewAllowsDone(db, ctx, [{ item, fromCategory: move.from.category, toCategory: move.to.category }]);
        }
        const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, {
            answerCommentId: comment.id,
            ...(move ? { stateId: move.to.id, stateCategory: move.to.category, ...stateTransitionEffects(move.from.category, move.to.category, item) } : {}),
        });
        if (count === 0) await throwWriteConflict(db, ctx, v, id);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_ANSWER_MARKED',
            entityType: 'WorkItem',
            entityId: id,
            details: `Marked the answer of ${keyOf(item)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['answerCommentId'] },
            metadata: { commentId: comment.id, fromCommentId: item.answerCommentId, ...(move ? { toStateId: move.to.id } : {}) },
        });
        if (move) {
            await applyStateAudit(db, ctx, item, move.from, move.to);
            // Every state it moves to is Done, so an open review round ends (A13a).
            await endOpenRoundsOnClose(db, ctx, [id], 'ITEM_CLOSED');
        }
        ringWatchers(db, ctx, id, 'answered', watchPhrase('answered'));
        return readWorkItem(db, ctx, v, id);
    });
}

export async function clearWorkItemAnswer(ctx: RequestContext, id: string, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    assertPerson(ctx);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await WorkItemRepository.lockForWrite(db, ctx, [id]);
        const item = await loadWritableItem(db, ctx, v, id);
        if (!item.answerCommentId) return readWorkItem(db, ctx, v, id);
        const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { answerCommentId: null });
        if (count === 0) await throwWriteConflict(db, ctx, v, id);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_ANSWER_CLEARED',
            entityType: 'WorkItem',
            entityId: id,
            details: `Cleared the answer of ${keyOf(item)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: ['answerCommentId'] },
            metadata: { fromCommentId: item.answerCommentId },
        });
        ringWatchers(db, ctx, id, 'updated', watchPhrase('answerCleared'));
        return readWorkItem(db, ctx, v, id);
    });
}

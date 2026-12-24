/**
 * Who may change a comment on a PM work item (Islestone module A2c;
 * Islestone's `comment.policies.ts`, its owner decision of 2026-11-19, same
 * licensor): the author edits; the author or one who administers the module
 * (`pm_admin.manage`) deletes, an administrator's delete of another person's
 * comment being moderation, audited as such. Pages ask `commentAffordances`
 * for every button; never restate the rule in a component.
 *
 * The marked answer (A10c, Islestone's owner decision 113): while a comment is
 * its item's answer, neither its author nor an administrator edits or deletes
 * it; the answer is cleared first (an administrator moderates by clearing,
 * then deleting). Marking one is offered to a person who may edit the item,
 * where its type's field set shows the answer (decision 118).
 */
import type { RequestContext } from '@/app-layer/types';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';

type Viewer = Pick<RequestContext, 'userId' | 'appPermissions'>;
type CommentRef = { authorUserId: string };

export const mayEditComment = (ctx: Viewer, comment: CommentRef) => comment.authorUserId === ctx.userId;

/** `author`, `moderation`, or `null` when the caller may not delete it. */
export function commentDeleteBasis(ctx: Viewer, comment: CommentRef): 'author' | 'moderation' | null {
    if (comment.authorUserId === ctx.userId) return 'author';
    return holdsPmKey(ctx, 'pm_admin', 'manage') ? 'moderation' : null;
}

/** Is this comment its item's marked answer? Then it is locked until the answer is cleared. */
export const isMarkedAnswer = (comment: { id: string }, item: { answerCommentId: string | null }) => item.answerCommentId === comment.id;

/**
 * What a reader may do with one comment, for the page's buttons.
 *
 * @param item what the item says of its answer: the comment marked, and
 *             whether this reader may mark one (they may edit the item, and
 *             its type's field set shows the answer)
 */
export function commentAffordances(ctx: Viewer, comment: CommentRef & { id: string }, item: { answerCommentId: string | null; mayMark: boolean }) {
    const isAnswer = isMarkedAnswer(comment, item);
    return {
        edit: !isAnswer && mayEditComment(ctx, comment),
        delete: !isAnswer && commentDeleteBasis(ctx, comment) !== null,
        markAnswer: !isAnswer && item.mayMark,
        isAnswer,
    };
}

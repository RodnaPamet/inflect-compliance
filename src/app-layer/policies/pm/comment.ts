/**
 * Who may change a comment on a PM work item (Islestone module A2c;
 * Islestone's `comment.policies.ts`, its owner decision of 2026-11-19, same
 * licensor): the author edits; the author or one who administers the module
 * (`pm_admin.manage`) deletes, an administrator's delete of another person's
 * comment being moderation, audited as such. Pages ask `commentAffordances`
 * for every button; never restate the rule in a component.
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

export function commentAffordances(ctx: Viewer, comment: CommentRef) {
    return { edit: mayEditComment(ctx, comment), delete: commentDeleteBasis(ctx, comment) !== null };
}

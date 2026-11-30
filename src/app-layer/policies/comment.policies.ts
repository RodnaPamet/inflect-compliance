/**
 * The comment policies (auditor step 8, #6037). The rules are the pure
 * functions in `src/lib/comments/comment-rules.ts`, which the comment thread
 * reads too; these throw on them.
 *
 * Reading a thread takes the ITEM's view key, posting adds `comments.create`.
 * Nothing here asks — or imports — a write policy of the item, so commenting
 * never grants editing it (`tests/guards/comment-grants-no-edit.test.ts`).
 *
 * A refusal about WHO acts (posting, editing, removing) writes a hash-chained
 * `AUTHZ_DENIED` row before it throws. Each error is built where it is thrown,
 * with its sentence written out, so the error dictionary sees every one.
 */
import { appendAuditEntry } from '@/lib/audit';
import { ConflictError, forbidden } from '@/lib/errors/types';
import {
    commentEditRefusal,
    commentRemoveRefusal,
    mayCommentOn,
    mayReadCommentTarget,
    type CommentFacts,
    type CommentTargetType,
} from '@/lib/comments/comment-rules';
import type { RequestContext } from '../types';

async function recordDenial(ctx: RequestContext, entityId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'Comment',
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

/** The item is readable, so its comments are. */
export function assertCanReadCommentTarget(ctx: RequestContext, type: CommentTargetType): void {
    if (!mayReadCommentTarget(ctx, type)) {
        throw forbidden('You do not have permission to view this item or its comments.', { reason: 'NO_TARGET_VIEW' });
    }
}

/** The item is readable and the context holds `comments.create`. */
export async function assertCanCommentOn(ctx: RequestContext, type: CommentTargetType, targetId: string): Promise<void> {
    assertCanReadCommentTarget(ctx, type);
    if (!mayCommentOn(ctx, type)) {
        await recordDenial(ctx, targetId, 'NO_COMMENT_PERMISSION');
        throw forbidden('You do not have permission to comment.', { reason: 'NO_COMMENT_PERMISSION' });
    }
}

/** The author edits their own standing comment, and nobody else does. */
export async function assertCanEditComment(
    ctx: RequestContext,
    commentId: string,
    comment: CommentFacts,
): Promise<void> {
    const refusal = commentEditRefusal(ctx, comment);
    if (refusal === 'COMMENT_REMOVED') {
        throw new ConflictError('This comment has been removed and can no longer be changed.', { reason: refusal });
    }
    if (refusal === 'NOT_AUTHOR') {
        await recordDenial(ctx, commentId, refusal);
        throw forbidden('Only the person who wrote a comment can edit it.', { reason: refusal });
    }
    if (refusal === 'NO_COMMENT_PERMISSION') {
        await recordDenial(ctx, commentId, refusal);
        throw forbidden('You do not have permission to comment.', { reason: refusal });
    }
}

/** The author removes their own comment; a moderator removes anybody's. */
export async function assertCanRemoveComment(
    ctx: RequestContext,
    commentId: string,
    comment: CommentFacts,
): Promise<void> {
    const refusal = commentRemoveRefusal(ctx, comment);
    if (refusal === 'COMMENT_REMOVED') {
        throw new ConflictError('This comment has been removed and can no longer be changed.', { reason: refusal });
    }
    if (refusal === 'NOT_AUTHOR_OR_MODERATOR') {
        await recordDenial(ctx, commentId, refusal);
        throw forbidden('Only the person who wrote a comment, or an owner or admin, can remove it.', { reason: refusal });
    }
}

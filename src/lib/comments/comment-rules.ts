/**
 * WHO MAY READ, POST, EDIT AND REMOVE A COMMENT (auditor step 8, #6037; owner
 * decisions 2026-11-30).
 *
 * Pure and client-safe: the use case (`src/app-layer/usecases/comments.ts`)
 * enforces these rules through `src/app-layer/policies/comment.policies.ts`,
 * and the comment thread offers exactly what they allow.
 *
 *   • READING a thread takes the ITEM's own view key — a control, evidence, a
 *     finding or an audit checklist item — never a comments key.
 *   • POSTING (a comment or a reply) takes that read plus `comments.create`.
 *   • EDITING is the author's alone, while the comment stands.
 *   • REMOVING is the author's, or anybody's under `comments.moderate`.
 *
 * Nothing here reads a WRITE key of the item: commenting on a control never
 * lets anybody edit it.
 */
import type { PermissionSet } from '@/lib/permissions';

/** The kinds of item a comment is on. */
export const COMMENT_TARGET_TYPES = ['CONTROL', 'EVIDENCE', 'FINDING', 'AUDIT_CHECKLIST_ITEM', 'EVIDENCE_REQUEST'] as const;
export type CommentTargetType = (typeof COMMENT_TARGET_TYPES)[number];

/** The `Comment` column that holds each kind of item. */
export const COMMENT_TARGET_COLUMN = {
    CONTROL: 'controlId',
    EVIDENCE: 'evidenceId',
    FINDING: 'findingId',
    AUDIT_CHECKLIST_ITEM: 'auditChecklistItemId',
    EVIDENCE_REQUEST: 'evidenceRequestId',
} as const satisfies Record<CommentTargetType, string>;

/** A comment's text is at most this long. */
export const COMMENT_MAX_LENGTH = 10_000;

/** What the rules read off a request context. */
export interface CommentViewer {
    readonly userId: string;
    readonly permissions: { readonly canRead: boolean; readonly canWrite: boolean; readonly canAdmin: boolean };
    /** Absent only for a context with no granular layer; then the coarse tier decides. */
    readonly appPermissions?: Pick<PermissionSet, 'controls' | 'evidence' | 'findings' | 'audits' | 'comments'> | null;
}

/** The item's own view key, by kind. */
const VIEW_KEY = {
    CONTROL: (p: NonNullable<CommentViewer['appPermissions']>) => p.controls?.view === true,
    EVIDENCE: (p: NonNullable<CommentViewer['appPermissions']>) => p.evidence?.view === true,
    FINDING: (p: NonNullable<CommentViewer['appPermissions']>) => p.findings?.view === true,
    AUDIT_CHECKLIST_ITEM: (p: NonNullable<CommentViewer['appPermissions']>) => p.audits?.view === true,
    // An evidence request (#6038); a draft is narrowed further by the usecase.
    EVIDENCE_REQUEST: (p: NonNullable<CommentViewer['appPermissions']>) => p.audits?.view === true,
} as const satisfies Record<CommentTargetType, unknown>;

/** May the viewer read the item, and so its comments? */
export function mayReadCommentTarget(viewer: CommentViewer, type: CommentTargetType): boolean {
    if (!viewer.permissions.canRead) return false;
    if (!viewer.appPermissions) return true;
    return VIEW_KEY[type](viewer.appPermissions);
}

/** Does the viewer hold `comments.create` (the coarse write tier with no granular layer)? */
export function holdsCommentCreate(viewer: CommentViewer): boolean {
    if (!viewer.appPermissions) return viewer.permissions.canWrite;
    return viewer.appPermissions.comments?.create === true;
}

/** Does the viewer hold `comments.moderate` (the coarse admin tier with no granular layer)? */
export function holdsCommentModerate(viewer: CommentViewer): boolean {
    if (!viewer.appPermissions) return viewer.permissions.canAdmin;
    return viewer.appPermissions.comments?.moderate === true;
}

/** May the viewer post a comment or a reply on this kind of item? */
export function mayCommentOn(viewer: CommentViewer, type: CommentTargetType): boolean {
    return mayReadCommentTarget(viewer, type) && holdsCommentCreate(viewer);
}

/** The parts of a comment the edit and remove rules read. */
export interface CommentFacts {
    readonly authorUserId: string;
    readonly removedAt: Date | string | null;
}

/** Why an edit is refused, or null when it is allowed. */
export type CommentEditRefusal = 'NOT_AUTHOR' | 'NO_COMMENT_PERMISSION' | 'COMMENT_REMOVED';

export function commentEditRefusal(viewer: CommentViewer, comment: CommentFacts): CommentEditRefusal | null {
    if (comment.removedAt) return 'COMMENT_REMOVED';
    if (comment.authorUserId !== viewer.userId) return 'NOT_AUTHOR';
    if (!holdsCommentCreate(viewer)) return 'NO_COMMENT_PERMISSION';
    return null;
}

/** Why a removal is refused, or null when it is allowed. */
export type CommentRemoveRefusal = 'NOT_AUTHOR_OR_MODERATOR' | 'COMMENT_REMOVED';

export function commentRemoveRefusal(viewer: CommentViewer, comment: CommentFacts): CommentRemoveRefusal | null {
    if (comment.removedAt) return 'COMMENT_REMOVED';
    if (holdsCommentModerate(viewer)) return null;
    if (comment.authorUserId === viewer.userId && holdsCommentCreate(viewer)) return null;
    return 'NOT_AUTHOR_OR_MODERATOR';
}

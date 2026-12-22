/**
 * Page comments' client-safe shapes and limits (Islestone module A26b;
 * Islestone's `src/lib/pages/comments.ts`, sub-phase 4.1d, same licensor; its
 * owner decisions 355 and 356).
 */
import type { AttachmentData } from '../files/attachments';
import type { ItemTextDocument } from '../item-text';

/**
 * A comment anchor's half: one Yjs relative position, base64 (decision 355),
 * at most `COMMENT_ANCHOR_MAX` characters. The CHECK `PmComment_anchor_shape`
 * holds the same pattern and length.
 */
export const COMMENT_ANCHOR_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
export const COMMENT_ANCHOR_MAX = 512;

/** The text range a root comment is on: two relative positions, or none (the whole page). */
export interface CommentAnchor {
    from: string;
    to: string;
}

/** Who may delete a comment, and why: its author, or one who administers the module, moderating. */
export type PageCommentDeleteBasis = 'author' | 'moderation';

export interface PageCommentData {
    id: string;
    pageId: string;
    /** The root it replies to; null: a root comment. */
    parentCommentId: string | null;
    authorUserId: string;
    /** The item-text document as the reader sees it; null when nothing of it reads. */
    body: ItemTextDocument | null;
    /** The people the comment's recorded mentions name (a chip shows only for these). */
    mentions: string[];
    /** Roots only; null: on the whole page. */
    anchor: CommentAnchor | null;
    /** Roots only. */
    resolvedAt: string | null;
    resolvedByUserId: string | null;
    editedAt: string | null;
    createdAt: string;
    /** Its files (A32a). */
    attachments: AttachmentData[];
    /** What the caller may do to this comment, asked on the server. */
    affordances: { edit: boolean; deleteBasis: PageCommentDeleteBasis | null };
}

export interface PageCommentsData {
    comments: PageCommentData[];
    /** The page holds more live comments than were read (`PAGE_COMMENTS_MAX`). */
    truncated: boolean;
    /** Whether the caller may comment, reply, resolve and reopen here. */
    mayComment: boolean;
}

/** A root and its replies, oldest first: how the panel shows a conversation. */
export interface PageCommentConversation {
    root: PageCommentData;
    replies: PageCommentData[];
}

/**
 * Group a page's comments into conversations, oldest root first; a reply
 * whose root was not read (past the bound) is left out.
 */
export function conversationsOf(comments: readonly PageCommentData[]): PageCommentConversation[] {
    const byRoot = new Map<string, PageCommentConversation>();
    const out: PageCommentConversation[] = [];
    for (const c of comments) {
        if (c.parentCommentId !== null) continue;
        const conv = { root: c, replies: [] };
        byRoot.set(c.id, conv);
        out.push(conv);
    }
    for (const c of comments) {
        if (c.parentCommentId === null) continue;
        byRoot.get(c.parentCommentId)?.replies.push(c);
    }
    return out;
}

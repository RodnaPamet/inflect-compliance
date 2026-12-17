/**
 * Auditor step 8 (#6037) — the bell for a new comment or reply on a control,
 * evidence, a finding or an audit checklist item.
 *
 * Recipients are decided by the use case (`usecases/comments.ts`): the item's
 * owner or assignee and, for a reply, the thread's earlier commenters, minus
 * the commenter, and only members who can read the item. This module writes
 * their rows.
 *
 * BELL ONLY, like watched-task activity (`./watcher.ts`): an e-mail per
 * comment is the notification fatigue that makes people stop reading the bell.
 *
 * The row NEVER carries the comment's text. The text is encrypted at rest and
 * a notification row is not; the message names the item and says there is a
 * new comment or reply (`COMMENT_ADDED` / `COMMENT_REPLY` in
 * `@/lib/notifications/stock-notifications`), which the bell words back in
 * the reader's language.
 *
 * `createMany({ skipDuplicates: true })` keyed on the comment and recipient,
 * so a retry of the same comment rings nobody twice.
 */
import type { PrismaClient } from '@prisma/client';

import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { STOCK_NOTIFICATIONS, stockNotificationText } from '@/lib/notifications/stock-notifications';
import { insertedNotificationIds } from './inserted-ids';

export interface CommentActivity {
    tenantId: string;
    commentId: string;
    /** Whether the comment answers a thread. */
    isReply: boolean;
    /** The item as a body names it, from plaintext columns only. */
    label: string;
    /** Where the bell opens the item. */
    linkUrl: string;
    /**
     * Where a Client recipient is sent instead (Infleqt Audit 3e): the client's
     * own request page, the only one a Client reaches. Set only for a request.
     */
    clientLinkUrl?: string;
    /** The recipients that link is for. */
    clientUserIds?: readonly string[];
}

export function buildCommentDedupeKey(a: CommentActivity, recipientUserId: string): string {
    return `${a.tenantId}:COMMENT:${a.commentId}:${recipientUserId}`;
}

export async function createCommentNotifications(
    db: Pick<PrismaClient, 'notification'>,
    recipientUserIds: readonly string[],
    a: CommentActivity,
): Promise<{ created: number }> {
    if (recipientUserIds.length === 0) return { created: 0 };

    const kind = a.isReply ? 'COMMENT_REPLY' : 'COMMENT_ADDED';
    const title = STOCK_NOTIFICATIONS[kind].title;
    const message = stockNotificationText(kind, { label: a.label });

    const clients = new Set(a.clientLinkUrl ? (a.clientUserIds ?? []) : []);
    const rows = recipientUserIds.map((userId) => ({
        tenantId: a.tenantId,
        userId,
        type: 'COMMENT_ADDED' as const,
        title,
        message,
        linkUrl: clients.has(userId) && a.clientLinkUrl ? a.clientLinkUrl : a.linkUrl,
        dedupeKey: buildCommentDedupeKey(a, userId),
    }));

    const result = await db.notification.createMany({ data: rows, skipDuplicates: true });

    if (result.count > 0) {
        const inserted = await insertedNotificationIds(db, a.tenantId, rows.map((r) => r.dedupeKey));
        for (const row of rows) {
            const written = inserted.get(row.dedupeKey);
            if (!written) continue;
            publishNotificationEvent(a.tenantId, row.userId, {
                id: written.id,
                type: row.type,
                title: row.title,
                message: row.message,
                read: false,
                linkUrl: row.linkUrl,
                createdAt: written.createdAt.toISOString(),
            });
        }
    }

    return { created: result.count };
}

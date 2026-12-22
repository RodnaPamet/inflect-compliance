/**
 * The PM module's own bells, read (Islestone module A12e; the reads of
 * Islestone's `notification-digest.ts`, same licensor). They are Platform's
 * `Notification` rows (owner decision 812), told apart by `sourceModule`.
 * Written by one file only, `src/app-layer/notifications/pm/bells.ts`.
 */
import type { NotificationType } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export class PmInboxRepository {
    /** The unread bells of `userIds` rung in a window and not marked done, newest first (the digest's). */
    static async unreadSince(db: PrismaTx, ctx: RequestContext, q: { userIds: readonly string[]; types: readonly NotificationType[]; since: Date; until: Date; take: number }) {
        if (q.userIds.length === 0 || q.types.length === 0) return [];
        return db.notification.findMany({
            where: {
                tenantId: ctx.tenantId,
                userId: { in: [...q.userIds] },
                sourceModule: 'PM',
                read: false,
                archivedAt: null,
                type: { in: [...q.types] },
                createdAt: { gte: q.since, lt: q.until },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: q.take,
            select: { userId: true, type: true, title: true, message: true, linkUrl: true, dedupeKey: true },
        });
    }
}

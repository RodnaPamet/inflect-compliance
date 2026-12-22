/**
 * The PM module's own bells, read, and marked read or Done (Islestone module
 * A12e, A12f; the reads of Islestone's `notification-digest.ts` and its
 * `NotificationRepository.ts`, same licensor). They are Platform's
 * `Notification` rows (owner decision 812), told apart by `sourceModule`.
 * Created by one file only, `src/app-layer/notifications/pm/bells.ts`.
 */
import type { NotificationType, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { InboxView } from '@/lib/modules/pm/inbox';
import { notificationNotices, recordNotice } from '@/lib/pm/live/collector';
import { buildKeysetWhere, keysetOrderBy, type CursorPayload, type KeysetOrder } from '@/lib/pm/pagination';

/** Newest first, the id breaking ties. */
export const INBOX_ORDER = { column: 'createdAt', direction: 'desc', kind: 'date' } as const satisfies KeysetOrder;

/** What a person changes on a row: read or unread, Done or back in the Inbox. */
export interface InboxChange {
    read?: boolean;
    done?: boolean;
}

const VIEW_WHERE: Readonly<Record<InboxView, Prisma.NotificationWhereInput>> = {
    unread: { read: false, archivedAt: null },
    all: { archivedAt: null },
    done: { archivedAt: { not: null } },
};

/** The caller's own rows of this module: every Inbox read and write starts here. */
const own = (ctx: RequestContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId, sourceModule: 'PM' }) as const;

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
    /** One page of the caller's own rows in a view, after the cursor, newest first (A12f). */
    static async page(db: PrismaTx, ctx: RequestContext, q: { view: InboxView; type?: NotificationType; cursor?: CursorPayload; take: number }) {
        return db.notification.findMany({
            where: {
                ...own(ctx),
                ...VIEW_WHERE[q.view],
                ...(q.type ? { type: q.type } : {}),
                ...(q.cursor ? buildKeysetWhere(INBOX_ORDER, q.cursor) : {}),
            },
            orderBy: keysetOrderBy(INBOX_ORDER),
            take: q.take,
            select: { id: true, type: true, title: true, message: true, read: true, archivedAt: true, linkUrl: true, createdAt: true, dedupeKey: true },
        });
    }

    /** What the caller's newest unread rows are about, for the count (A12f). */
    static async unreadKeys(db: PrismaTx, ctx: RequestContext, take: number) {
        return db.notification.findMany({
            where: { ...own(ctx), ...VIEW_WHERE.unread },
            orderBy: keysetOrderBy(INBOX_ORDER),
            take,
            select: { type: true, dedupeKey: true },
        });
    }

    /** Change one of the caller's own rows. Done also reads it. `readAt` follows `read` by trigger (P9), the first time only. */
    static async updateOne(db: PrismaTx, ctx: RequestContext, id: string, change: InboxChange, now: Date = new Date()): Promise<number> {
        const read = change.read ?? (change.done === true ? true : undefined);
        const { count } = await db.notification.updateMany({
            where: { ...own(ctx), id },
            data: { ...(read === undefined ? {} : { read }), ...(change.done === undefined ? {} : { archivedAt: change.done ? now : null }) },
        });
        if (count > 0) recordNotice(db, ctx.tenantId, ...notificationNotices([ctx.userId]));
        return count;
    }

    /** Every unread row still in the caller's Inbox, read. */
    static async markAllRead(db: PrismaTx, ctx: RequestContext): Promise<number> {
        const { count } = await db.notification.updateMany({ where: { ...own(ctx), ...VIEW_WHERE.unread }, data: { read: true } });
        if (count > 0) recordNotice(db, ctx.tenantId, ...notificationNotices([ctx.userId]));
        return count;
    }

    /**
     * Delete at most `take` of the workspace's own rows of this module marked
     * Done before one day, or read (and not Done) before another (A12g).
     * Nobody is told: the rows are long out of every count.
     */
    static async purgeExpired(db: PrismaTx, ctx: RequestContext, cut: { doneBefore: Date; readBefore: Date }, take: number): Promise<number> {
        const rows = await db.notification.findMany({
            where: {
                tenantId: ctx.tenantId,
                sourceModule: 'PM',
                OR: [{ archivedAt: { lt: cut.doneBefore } }, { archivedAt: null, read: true, readAt: { lt: cut.readBefore } }],
            },
            take,
            select: { id: true },
        });
        if (rows.length === 0) return 0;
        const { count } = await db.notification.deleteMany({ where: { tenantId: ctx.tenantId, sourceModule: 'PM', id: { in: rows.map((r) => r.id) } } });
        return count;
    }
}

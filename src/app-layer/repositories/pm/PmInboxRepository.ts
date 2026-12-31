/**
 * The PM module's own bells, read, and marked read or Done (Islestone module
 * A12e, A12f; the reads of Islestone's `notification-digest.ts` and its
 * `NotificationRepository.ts`, same licensor). They are Platform's
 * `Notification` rows (owner decision 812), told apart by `sourceModule`.
 * Created by one file only, `src/app-layer/notifications/pm/bells.ts`.
 */
import { Prisma, type NotificationType } from '@prisma/client';

import type { NamedSubject } from '@/app-layer/domain/pm/bell-key';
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
            select: { type: true, dedupeKey: true, linkUrl: true },
        });
    }

    /**
     * The projects of what bells name, by `kind:id` (8.4b): deleted records too, since a
     * bell outlives what it is about. Each kind by its key, so the read is as long as the
     * bells asked about; a rule's author alone may have several.
     */
    static async projectsOfSubjects(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, subjects: readonly NamedSubject[]): Promise<Map<string, string[]>> {
        const out = new Map<string, string[]>();
        if (subjects.length === 0) return out;
        const { tenantId } = ctx;
        const byId = (table: Prisma.Sql) => (kind: string, ids: string[]) =>
            Prisma.sql`SELECT ${`${kind}:`} || r."id" AS "subject", r."projectId" FROM ${table} r WHERE r."tenantId" = ${tenantId} AND r."id" = ANY(${ids}::text[]) AND r."projectId" IS NOT NULL`;
        const readOf: Readonly<Record<NamedSubject['kind'], (kind: string, ids: string[]) => Prisma.Sql>> = {
            workItem: byId(Prisma.sql`"pm"."WorkItem"`),
            page: byId(Prisma.sql`"pm"."Page"`),
            checklistRecord: byId(Prisma.sql`"pm"."ChecklistRecord"`),
            statusReport: byId(Prisma.sql`"pm"."StatusReport"`),
            intakeRequest: byId(Prisma.sql`"pm"."IntakeRequest"`),
            webhook: byId(Prisma.sql`"pm"."Webhook"`),
            rule: byId(Prisma.sql`"pm"."PmAutomationRule"`),
            rulesOf: (kind, ids) => Prisma.sql`
                SELECT DISTINCT ${`${kind}:`} || r."createdByUserId" AS "subject", r."projectId"
                  FROM "pm"."PmAutomationRule" r WHERE r."tenantId" = ${tenantId} AND r."createdByUserId" = ANY(${ids}::text[]) AND r."projectId" IS NOT NULL`,
            execution: (kind, ids) => Prisma.sql`
                SELECT ${`${kind}:`} || e."id" AS "subject", p."projectId"
                  FROM "pm"."PmAutomationExecution" e
                  JOIN "pm"."PmAutomationRule" r ON r."id" = e."ruleId" AND r."tenantId" = e."tenantId"
                 CROSS JOIN LATERAL (VALUES (r."projectId"), (e."payloadJson"->>'projectId')) p("projectId")
                 WHERE e."tenantId" = ${tenantId} AND e."id" = ANY(${ids}::text[]) AND p."projectId" IS NOT NULL`,
            reply: (kind, ids) => Prisma.sql`
                SELECT ${`${kind}:`} || r."id" AS "subject", i."projectId"
                  FROM "pm"."InboundCommentEmail" r
                  JOIN "pm"."WorkItem" i ON i."id" = r."workItemId" AND i."tenantId" = r."tenantId"
                 WHERE r."tenantId" = ${tenantId} AND r."id" = ANY(${ids}::text[])`,
            prefix: (kind, ids) => Prisma.sql`SELECT ${`${kind}:`} || r."prefix" AS "subject", r."projectId" FROM "pm"."ProjectKeyPrefix" r WHERE r."tenantId" = ${tenantId} AND r."prefix" = ANY(${ids}::text[])`,
        };
        // Only the kinds that were named are asked.
        const named = new Map<NamedSubject['kind'], Set<string>>();
        for (const { kind, id } of subjects) named.set(kind, (named.get(kind) ?? new Set()).add(id));
        const rows = await db.$queryRaw<Array<{ subject: string; projectId: string }>>(Prisma.join([...named].map(([kind, ids]) => readOf[kind](kind, [...ids])), ' UNION ALL '));
        for (const { subject, projectId } of rows) out.set(subject, [...(out.get(subject) ?? []), projectId]);
        return out;
    }

    /** One page of the bells these people have not marked Done, by id (8.4b). */
    static async keptBellsOf(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, userIds: readonly string[], after: string | null, take: number) {
        if (userIds.length === 0) return [];
        return db.notification.findMany({
            where: { tenantId: ctx.tenantId, sourceModule: 'PM', userId: { in: [...userIds] }, archivedAt: null, ...(after ? { id: { gt: after } } : {}) },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, userId: true, type: true, dedupeKey: true, linkUrl: true },
        });
    }

    /** Mark these bells Done, whoever they are of: the module's own act, for people who lost the project they speak of (8.4b). */
    static async finish(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, bells: ReadonlyArray<{ id: string; userId: string }>, now: Date): Promise<number> {
        if (bells.length === 0) return 0;
        const { count } = await db.notification.updateMany({ where: { tenantId: ctx.tenantId, sourceModule: 'PM', id: { in: bells.map((b) => b.id) }, archivedAt: null }, data: { read: true, archivedAt: now } });
        recordNotice(db, ctx.tenantId, ...notificationNotices([...new Set(bells.map((b) => b.userId))]));
        return count;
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

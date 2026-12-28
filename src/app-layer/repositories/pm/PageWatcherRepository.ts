/**
 * Who follows a PM page (Islestone module A26a; Islestone's
 * `PageWatcherRepository`, sub-phase 4.1c, same licensor; its ADR 0006 "Page
 * watcher", owner decision 364). A row names an ACTIVE member when written
 * (the caller locks the people first, `PmMemberRepository`); the page and the
 * membership cascade. Every query filters by `tenantId`.
 *
 * It records no change notice: who watches is shown to the person themselves
 * and as a count, read again after their own act.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most watchers of one page a bell reaches (as an item's, `WorkItemWatcherRepository`). */
export const PAGE_WATCHERS_RUNG = 200;

export class PageWatcherRepository {
    static async isWatching(db: PrismaTx, ctx: Ctx, pageId: string, userId: string): Promise<boolean> {
        const row = await db.pageWatcher.findFirst({ where: { tenantId: ctx.tenantId, pageId, userId }, select: { userId: true } });
        return row !== null;
    }

    /** Who watches the page, at most `PAGE_WATCHERS_RUNG`, for a comment's bell (A26b). */
    static async listUserIds(db: PrismaTx, ctx: Ctx, pageId: string): Promise<string[]> {
        const rows = await db.pageWatcher.findMany({
            where: { tenantId: ctx.tenantId, pageId },
            orderBy: { userId: 'asc' },
            take: PAGE_WATCHERS_RUNG,
            select: { userId: true },
        });
        return rows.map((r) => r.userId);
    }

    /** How many people watch the page. */
    static async count(db: PrismaTx, ctx: Ctx, pageId: string): Promise<number> {
        return db.pageWatcher.count({ where: { tenantId: ctx.tenantId, pageId } });
    }

    /** Add people. Answers those who were not watching before. */
    static async addMany(db: PrismaTx, ctx: Ctx, pageId: string, userIds: readonly string[]): Promise<string[]> {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return [];
        const already = await db.pageWatcher.findMany({
            where: { tenantId: ctx.tenantId, pageId, userId: { in: unique } },
            take: unique.length,
            select: { userId: true },
        });
        const have = new Set(already.map((r) => r.userId));
        const fresh = unique.filter((id) => !have.has(id));
        if (fresh.length === 0) return [];
        await db.pageWatcher.createMany({ data: fresh.map((userId) => ({ tenantId: ctx.tenantId, pageId, userId })), skipDuplicates: true });
        return fresh;
    }

    /** Stop one person watching; whether a row went. */
    static async remove(db: PrismaTx, ctx: Ctx, pageId: string, userId: string): Promise<boolean> {
        const { count } = await db.pageWatcher.deleteMany({ where: { tenantId: ctx.tenantId, pageId, userId } });
        return count > 0;
    }

    /** Stop these people watching a project's live pages, or these pages, at most `take` rows (8.4d: they no longer see them). How many went. */
    static async removeMany(db: PrismaTx, ctx: Ctx, of: { projectId: string } | { pageIds: readonly string[] }, userIds: readonly string[], take = 1_000_000): Promise<number> {
        if (userIds.length === 0) return 0;
        const pages = 'projectId' in of ? Prisma.sql`p."projectId" = ${of.projectId} AND p."deletedAt" IS NULL` : Prisma.sql`p."id" = ANY(${[...of.pageIds]}::text[])`;
        return db.$executeRaw`
            DELETE FROM "pm"."PageWatcher" d USING (
                SELECT w."pageId", w."userId"
                  FROM "pm"."Page" p JOIN "pm"."PageWatcher" w ON w."pageId" = p."id" AND w."tenantId" = p."tenantId"
                 WHERE p."tenantId" = ${ctx.tenantId} AND ${pages} AND w."userId" = ANY(${[...userIds]}::text[])
                 LIMIT ${take}) gone
             WHERE d."tenantId" = ${ctx.tenantId} AND d."pageId" = gone."pageId" AND d."userId" = gone."userId"`;
    }
}

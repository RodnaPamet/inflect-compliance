/**
 * The PM scale seed's records that grow by themselves (Islestone module A41a):
 *
 *   - page versions: two automatic ones a page, twenty on one page in ten over
 *     a hundred days (past the week the compaction keeps whole), and a saved
 *     one on one page in five. The seed's pages hold their words and no document
 *     (`./pages.ts`), so every version holds one document of a page's width;
 *   - weeks: every writer's last 26, the two newest submitted, the older ones
 *     approved and one in twenty returned, never decided by the person whose
 *     week it is;
 *   - the bell: two notices an item (100,000 at most) over 170 days, half to
 *     the item's assignee and half evenly over the writers, in the order they
 *     came: four in ten done, four in ten read, the rest unread. Those the
 *     nightly job would have purged are left out.
 */
import { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';
import { encryptWithKey } from '@/lib/security/encryption';
import { getTenantDek } from '@/lib/security/tenant-key-manager';

import { draw, idFrom } from './draws';

const WEEKS = 26;
const NOTICES_PER_ITEM = 2;
const NOTICES_MAX = 100_000;
const NOTICE_DAYS = 170;

/** The page versions, weeks and notices of a workspace, each written once, when it holds none. */
export async function ensureRecords(tenantId: string, writerIds: readonly string[]): Promise<void> {
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        if (!(await prisma.pageVersion.findFirst({ where: { tenantId }, select: { id: true } }))) await insertPageVersions(tenantId);
        if (!(await prisma.timesheet.findFirst({ where: { tenantId }, select: { id: true } }))) await insertWeeks(tenantId, writerIds);
        if (!(await prisma.notification.findFirst({ where: { tenantId, sourceModule: 'PM' }, select: { id: true } }))) await insertNotices(tenantId, writerIds);
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PageVersion"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Timesheet"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "public"."Notification"');
}

async function insertPageVersions(tenantId: string): Promise<void> {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'What was agreed, why, and what it leaves open for the next time. '.repeat(3) }] };
    const document = encryptWithKey(await getTenantDek(tenantId), JSON.stringify({ type: 'doc', content: Array.from({ length: 8 }, () => paragraph) }));
    const page = Prisma.sql`p."id"`;
    await prisma.$executeRaw`
        INSERT INTO "pm"."PageVersion" ("id", "tenantId", "pageId", "number", "origin", "name", "contentJson", "schemaRevision", "createdByUserId", "contributorIds", "createdAt")
        SELECT ${idFrom(Prisma.sql`p."id" || ':' || n`, ':version')}, p."tenantId", p."id", n,
               (CASE WHEN n > v."automatic" THEN 'SAVED' ELSE 'AUTOMATIC' END)::"pm"."PageVersionOrigin", CASE WHEN n > v."automatic" THEN 'Agreed' END,
               ${document}, 1, CASE WHEN n > v."automatic" THEN p."createdByUserId" END, ARRAY[p."createdByUserId"],
               now() - make_interval(hours => (v."all" - n + 1) * 119)
          FROM "pm"."Page" p
         CROSS JOIN LATERAL (SELECT a AS "automatic", a + CASE WHEN ${draw(page, 52, 1000)} < 200 THEN 1 ELSE 0 END AS "all"
                               FROM (SELECT CASE WHEN ${draw(page, 51, 1000)} < 100 THEN 20 ELSE 2 END AS a) x) v
         CROSS JOIN LATERAL generate_series(1, v."all") n
         WHERE p."tenantId" = ${tenantId} AND p."deletedAt" IS NULL`;
}

async function insertWeeks(tenantId: string, writerIds: readonly string[]): Promise<void> {
    const explanation = encryptWithKey(await getTenantDek(tenantId), 'Friday is missing.');
    const week = Prisma.sql`(u."id" || ':' || n)`;
    await prisma.$executeRaw`
        INSERT INTO "pm"."Timesheet" ("id", "tenantId", "userId", "weekStart", "status", "submittedAt", "decidedAt", "decidedByUserId", "returnExplanation", "createdAt", "updatedAt")
        SELECT ${idFrom(week, ':week')}, ${tenantId}, u."id", d."monday", d."status", d."monday" + 5, CASE WHEN n > 2 THEN d."monday" + 7 END,
               CASE WHEN n > 2 THEN CASE WHEN u."id" = ${writerIds[0]!} THEN ${writerIds[1]!} ELSE ${writerIds[0]!} END END,
               CASE WHEN d."status" = 'RETURNED' THEN ${explanation} END, d."monday" + 5, d."monday" + 7
          FROM unnest(${[...writerIds]}::text[]) AS u("id")
         CROSS JOIN generate_series(1, ${WEEKS}::int) n
         CROSS JOIN LATERAL (SELECT date_trunc('week', now())::date - 7 * n AS "monday",
                                    (CASE WHEN n <= 2 THEN 'SUBMITTED' WHEN ${draw(week, 61, 1000)} < 50 THEN 'RETURNED' ELSE 'APPROVED' END)::"pm"."TimesheetStatus" AS "status") d`;
}

async function insertNotices(tenantId: string, writerIds: readonly string[]): Promise<void> {
    const items = await prisma.workItem.count({ where: { tenantId, deletedAt: null } });
    const n = Math.min(NOTICES_MAX, items * NOTICES_PER_ITEM);
    const notice = Prisma.sql`(${tenantId} || ':notice:' || g)`;
    await prisma.$executeRaw`
        WITH items AS MATERIALIZED (
            SELECT "id", "title", "assigneeId", (row_number() OVER (ORDER BY md5("id")) - 1)::int AS k FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
        ), rows AS (
            SELECT g, ${draw(notice, 71, items)} AS k, ${draw(notice, 72, 1000)} AS d, (${[...writerIds]}::text[])[1 + ${draw(notice, 73, writerIds.length)}] AS "drawn",
                   now() - interval '1 minute' - (${NOTICE_DAYS} * interval '1 day') * ((${n}::float8 - g) / ${n}::float8) AS "at"
              FROM generate_series(1, ${n}::int) g
        )
        INSERT INTO "public"."Notification" ("id", "tenantId", "userId", "type", "title", "message", "read", "readAt", "archivedAt", "linkUrl", "dedupeKey", "sourceModule", "createdAt")
        SELECT ${idFrom(notice, '')}, ${tenantId}, u."id", 'PM_WORK_ITEM_COMMENTED', 'New comment', i."title", d < 800, CASE WHEN d < 800 THEN "at" + interval '2 hours' END,
               CASE WHEN d < 400 THEN "at" + interval '1 day' END, '/pm/items/' || i."id", ${tenantId} || ':PM_WORK_ITEM_COMMENTED:' || i."id" || ':seed' || g || ':' || u."id", 'PM', "at"
          FROM rows JOIN items i ON i.k = rows.k
         CROSS JOIN LATERAL (SELECT CASE WHEN g % 2 = 0 THEN COALESCE(i."assigneeId", "drawn") ELSE "drawn" END AS "id") u
         -- The nightly job keeps a done notice ninety days.
         WHERE NOT (d < 400 AND "at" < now() - interval '88 days')
         ORDER BY g`;
}

/** What the versions, weeks and notices promise, as problems (none when they hold). */
export async function verifyRecords(tenantId: string, slug: string, writers: number): Promise<string[]> {
    const problems: string[] = [];
    const pages = await prisma.page.count({ where: { tenantId, deletedAt: null } });
    const versions = await prisma.pageVersion.count({ where: { tenantId } });
    if (versions < pages * 3 || versions > pages * 6) problems.push(`${slug} has ${versions} page versions for ${pages} pages, about four each expected`);
    const weeks = await prisma.timesheet.count({ where: { tenantId } });
    if (weeks !== writers * WEEKS) problems.push(`${slug} has ${weeks} submitted weeks, ${WEEKS} for each of ${writers} writers expected`);
    const items = await prisma.workItem.count({ where: { tenantId, deletedAt: null } });
    const notices = await prisma.notification.count({ where: { tenantId, sourceModule: 'PM' } });
    const drawn = Math.min(NOTICES_MAX, items * NOTICES_PER_ITEM);
    if (notices < drawn * 0.6 || notices > drawn) problems.push(`${slug} has ${notices} notices, about ${Math.round(drawn * 0.8)} expected`);
    return problems;
}

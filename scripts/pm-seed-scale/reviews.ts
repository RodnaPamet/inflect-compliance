/**
 * The PM scale seed's watchers and review rounds (Islestone module A41a), so
 * My work's Watching and To review, the review reminders and the waits report
 * read a workspace that has them:
 *
 *   - a watcher on half of the live items, drawn evenly from the writers
 *     (Islestone's `RATIOS.watched`);
 *   - an open round on half of the started items, and a completed one on three
 *     in ten of the done items. Three rounds in ten have two steps, each step
 *     two reviewers, never the item's assignee; the heavy member is drawn for
 *     about three steps in ten.
 *
 * Written in the order a round lives, because the database refuses any other
 * (`work_item_review_*_frozen`): the round open and its steps pending with
 * their reviewers, then step by step opened, signed off and completed, then
 * the round. No audit entry and no notice.
 */
import { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { draw, drawUser, idFrom } from './draws';

const WATCHED_IN_1000 = 500;
const OPEN_ROUND_IN_1000 = 500;
const DONE_ROUND_IN_1000 = 300;
const TWO_STEPS_IN_1000 = 300;
const HEAVY_REVIEWER_IN_1000 = 150;
const STEPS_MAX = 2;

/** The watchers and rounds of a workspace, written once, when it holds none. */
export async function ensureReviews(tenantId: string, writerIds: readonly string[]): Promise<void> {
    if (await prisma.workItemReviewRound.findFirst({ where: { tenantId }, select: { id: true } })) return;
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.$executeRaw`
            INSERT INTO "pm"."WorkItemWatcher" ("tenantId", "workItemId", "userId", "createdAt")
            SELECT w."tenantId", w."id", (${[...writerIds]}::text[])[1 + ${draw(Prisma.sql`w."id"`, 1, writerIds.length)}], w."createdAt"
              FROM "pm"."WorkItem" w
             WHERE w."tenantId" = ${tenantId} AND w."deletedAt" IS NULL AND ${draw(Prisma.sql`w."id"`, 2, 1000)} < ${WATCHED_IN_1000}`;
        await insertRounds(tenantId, writerIds);
        for (let position = 1; position <= STEPS_MAX; position++) {
            // guardrail-allow: n+1 — two steps at most, once.
            await liveThroughStep(tenantId, position);
        }
        await prisma.$executeRaw`
            UPDATE "pm"."WorkItemReviewRound" r
               SET "status" = 'COMPLETED', "endedAt" = s."endedAt", "endedByUserId" = r."startedByUserId", "endReason" = 'COMPLETED', "version" = 2
              FROM (SELECT "roundId", max("endedAt") AS "endedAt" FROM "pm"."WorkItemReviewStep" WHERE "tenantId" = ${tenantId} AND "endedAt" IS NOT NULL GROUP BY 1) s
             WHERE s."roundId" = r."id" AND r."tenantId" = ${tenantId}
               AND NOT EXISTS (SELECT 1 FROM "pm"."WorkItemReviewStep" p WHERE p."roundId" = r."id" AND p."endedAt" IS NULL)`;
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemWatcher"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemReviewRound"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemReviewStep"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemReviewer"');
}

/** Every round open, its steps pending, its reviewers asked nothing yet. */
async function insertRounds(tenantId: string, writerIds: readonly string[]): Promise<void> {
    const item = Prisma.sql`w."id"`;
    // An open round was sent within the last two weeks; a completed one three days before the item was done.
    await prisma.$executeRaw`
        INSERT INTO "pm"."WorkItemReviewRound" ("id", "tenantId", "workItemId", "number", "status", "startedByUserId", "startedAt", "createdById", "createdAt")
        SELECT ${idFrom(item, ':round')}, w."tenantId", w."id", 1, 'OPEN', w."createdByUserId", s."at", w."createdByUserId", s."at"
          FROM "pm"."WorkItem" w
         CROSS JOIN LATERAL (SELECT CASE WHEN w."stateCategory" = 'DONE' THEN w."completedAt" - interval '3 days'
                                         ELSE now() - make_interval(days => ${draw(item, 11, 14)}, mins => 5) END AS "at") s
         WHERE w."tenantId" = ${tenantId} AND w."deletedAt" IS NULL
           AND ((w."stateCategory" = 'STARTED' AND ${draw(item, 12, 1000)} < ${OPEN_ROUND_IN_1000})
             OR (w."stateCategory" = 'DONE' AND ${draw(item, 12, 1000)} < ${DONE_ROUND_IN_1000}))`;
    const round = Prisma.sql`r."id"`;
    await prisma.$executeRaw`
        INSERT INTO "pm"."WorkItemReviewStep" ("id", "tenantId", "roundId", "workItemId", "position", "name", "mode", "dueInWorkingDays", "createdAt")
        SELECT ${idFrom(round, ':step')} || n, r."tenantId", r."id", r."workItemId", n, CASE n WHEN 1 THEN 'Check' ELSE 'Approval' END, 'ALL', 1 + n, r."createdAt"
          FROM "pm"."WorkItemReviewRound" r
         CROSS JOIN LATERAL generate_series(1, CASE WHEN ${draw(round, 13, 1000)} < ${TWO_STEPS_IN_1000} THEN 2 ELSE 1 END) n
         WHERE r."tenantId" = ${tenantId}`;
    // Eight candidates a step, the first two that differ and are not the assignee.
    const pick = Prisma.sql`(s."id" || ':' || n)`;
    await prisma.$executeRaw`
        INSERT INTO "pm"."WorkItemReviewer" ("id", "tenantId", "stepId", "roundId", "workItemId", "userId", "addedById", "createdAt")
        SELECT ${idFrom(Prisma.sql`c."stepId" || c."userId"`, ':reviewer')}, c."tenantId", c."stepId", c."roundId", c."workItemId", c."userId", c."createdById", c."createdAt"
          FROM (SELECT d.*, row_number() OVER (PARTITION BY d."stepId" ORDER BY d."n") AS "nth"
                  FROM (SELECT DISTINCT ON (s."id", u."userId") s."tenantId", s."id" AS "stepId", s."roundId", s."workItemId", u."userId", r."createdById", s."createdAt", n
                          FROM "pm"."WorkItemReviewStep" s
                          JOIN "pm"."WorkItemReviewRound" r ON r."id" = s."roundId"
                          JOIN "pm"."WorkItem" w ON w."id" = s."workItemId"
                         CROSS JOIN generate_series(1, 8) n
                         CROSS JOIN LATERAL (SELECT ${drawUser(writerIds, pick, 14, HEAVY_REVIEWER_IN_1000)} AS "userId") u
                         WHERE s."tenantId" = ${tenantId} AND u."userId" IS DISTINCT FROM w."assigneeId"
                         ORDER BY s."id", u."userId", n) d) c
         WHERE c."nth" <= 2`;
}

/** Opens the steps of a position whose turn it is; those of a done item are signed off and completed. */
async function liveThroughStep(tenantId: string, position: number): Promise<void> {
    await prisma.$executeRaw`
        UPDATE "pm"."WorkItemReviewStep" s
           SET "status" = 'OPEN', "openedAt" = o."at", "dueOn" = (o."at" + make_interval(days => s."dueInWorkingDays"))::date
          FROM (SELECT p."id", COALESCE((SELECT b."endedAt" FROM "pm"."WorkItemReviewStep" b WHERE b."roundId" = p."roundId" AND b."position" = p."position" - 1), r."startedAt") AS "at"
                  FROM "pm"."WorkItemReviewStep" p JOIN "pm"."WorkItemReviewRound" r ON r."id" = p."roundId"
                 WHERE p."tenantId" = ${tenantId} AND p."position" = ${position}
                   AND NOT EXISTS (SELECT 1 FROM "pm"."WorkItemReviewStep" b WHERE b."roundId" = p."roundId" AND b."position" < p."position" AND b."endedAt" IS NULL)) o
         WHERE o."id" = s."id"`;
    await prisma.$executeRaw`
        UPDATE "pm"."WorkItemReviewer" v
           SET "outcome" = 'SIGNED_OFF', "respondedAt" = s."openedAt" + interval '1 day', "itemVersionAt" = 1
          FROM "pm"."WorkItemReviewStep" s JOIN "pm"."WorkItem" w ON w."id" = s."workItemId"
         WHERE s."id" = v."stepId" AND s."tenantId" = ${tenantId} AND s."position" = ${position} AND s."status" = 'OPEN' AND w."stateCategory" = 'DONE'`;
    await prisma.$executeRaw`
        UPDATE "pm"."WorkItemReviewStep" s
           SET "status" = 'COMPLETED', "endedAt" = s."openedAt" + interval '1 day'
          FROM "pm"."WorkItem" w
         WHERE w."id" = s."workItemId" AND s."tenantId" = ${tenantId} AND s."position" = ${position} AND s."status" = 'OPEN' AND w."stateCategory" = 'DONE'`;
}

/** What the watchers and rounds promise, as problems (none when they hold). */
export async function verifyReviews(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const [n] = await prisma.$queryRaw<Array<Record<'live' | 'started' | 'done' | 'watchers' | 'open' | 'completed' | 'stepless' | 'unasked' | 'self', number>>>`
        SELECT (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL)::int AS live,
               (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL AND "stateCategory" = 'STARTED')::int AS started,
               (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL AND "stateCategory" = 'DONE')::int AS done,
               (SELECT count(*) FROM "pm"."WorkItemWatcher" WHERE "tenantId" = ${tenantId})::int AS watchers,
               (SELECT count(*) FROM "pm"."WorkItemReviewRound" WHERE "tenantId" = ${tenantId} AND "status" = 'OPEN')::int AS open,
               (SELECT count(*) FROM "pm"."WorkItemReviewRound" WHERE "tenantId" = ${tenantId} AND "status" = 'COMPLETED')::int AS completed,
               (SELECT count(*) FROM "pm"."WorkItemReviewRound" r WHERE r."tenantId" = ${tenantId} AND r."status" = 'OPEN'
                   AND (SELECT count(*) FROM "pm"."WorkItemReviewStep" s WHERE s."roundId" = r."id" AND s."status" = 'OPEN') <> 1)::int AS stepless,
               (SELECT count(*) FROM "pm"."WorkItemReviewStep" s WHERE s."tenantId" = ${tenantId}
                   AND NOT EXISTS (SELECT 1 FROM "pm"."WorkItemReviewer" v WHERE v."stepId" = s."id"))::int AS unasked,
               (SELECT count(*) FROM "pm"."WorkItemReviewer" v JOIN "pm"."WorkItem" w ON w."id" = v."workItemId"
                 WHERE v."tenantId" = ${tenantId} AND v."userId" = w."assigneeId")::int AS self`;
    if (!n) return [`${slug}: the reviews could not be read`];
    const off = (is: number, share: number, of: number) => is < (of * share * 0.7) / 1000 || is > (of * share * 1.3) / 1000;
    if (off(n.watchers, WATCHED_IN_1000, n.live)) problems.push(`${slug} has ${n.watchers} watchers for ${n.live} live items, about half expected`);
    if (n.open === 0 || (n.started >= 300 && off(n.open, OPEN_ROUND_IN_1000, n.started))) problems.push(`${slug} has ${n.open} open review rounds for ${n.started} started items, about half expected`);
    if (off(n.completed, DONE_ROUND_IN_1000, n.done)) problems.push(`${slug} has ${n.completed} completed review rounds for ${n.done} done items, about three in ten expected`);
    if (n.stepless > 0) problems.push(`${slug} has ${n.stepless} open rounds without exactly one open step`);
    if (n.unasked > 0) problems.push(`${slug} has ${n.unasked} review steps without a reviewer`);
    if (n.self > 0) problems.push(`${slug} has ${n.self} reviewers who are the item's assignee`);
    return problems;
}

/**
 * The PM scale seed's agents on work items (Islestone module 6.3b), so the
 * "Delegate" filter, its options and My Work's "An agent asks you" are planned
 * on a workspace that has them:
 *
 *   - one in twenty of the open items somebody is assigned to is handed to one
 *     of five agents, by its assignee;
 *   - each was handed over eight times before, sessions that ended, and has a
 *     live one: one in ten not picked up yet, three in ten waiting for an
 *     answer, the rest at work.
 *
 * The agents are ids alone: no list read asks the register before its page is
 * read, and `DelegateSession.agentId` has no foreign key. No entry, no audit
 * entry and no notice.
 */
import { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { draw, idFrom } from './draws';

const DELEGATED_IN_1000 = 50;
const AGENTS = 5;
const ENDED_EACH = 8;

/** The delegated items and their sessions of a workspace, written once, when it holds none. */
export async function ensureDelegates(tenantId: string): Promise<void> {
    if (await prisma.delegateSession.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const item = Prisma.sql`w."id"`;
    const session = Prisma.sql`s."id"`;
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.$executeRaw`
            UPDATE "pm"."WorkItem" w
               SET "delegateAgentId" = ${idFrom(Prisma.sql`w."tenantId" || ${draw(item, 31, AGENTS)}`, ':agent')}
             WHERE w."tenantId" = ${tenantId} AND w."deletedAt" IS NULL AND w."assigneeId" IS NOT NULL
               AND w."stateCategory" NOT IN ('DONE', 'CANCELLED') AND ${draw(item, 32, 1000)} < ${DELEGATED_IN_1000}`;
        for (let n = 0; n <= ENDED_EACH; n++) {
            // guardrail-allow: n+1 — nine rounds, once: an item takes one live session at a time.
            await prisma.$executeRaw`
                INSERT INTO "pm"."DelegateSession" ("id", "tenantId", "workItemId", "agentId", "invocation", "startedByUserId", "createdAt")
                SELECT ${idFrom(item, `:delegate:${n}`)}, w."tenantId", w."id", w."delegateAgentId", 'DELEGATION', w."assigneeId", w."createdAt" + make_interval(hours => ${n}::int)
                  FROM "pm"."WorkItem" w
                 WHERE w."tenantId" = ${tenantId} AND w."delegateAgentId" IS NOT NULL`;
            if (n < ENDED_EACH) {
                // guardrail-allow: n+1 — as above.
                await prisma.$executeRaw`
                    UPDATE "pm"."DelegateSession" s
                       SET "status" = 'COMPLETE', "endReason" = 'FINISHED', "pickedUpAt" = s."createdAt" + interval '5 minutes', "lastSignAt" = s."createdAt" + interval '50 minutes', "endedAt" = s."createdAt" + interval '50 minutes'
                     WHERE s."tenantId" = ${tenantId} AND s."endedAt" IS NULL`;
            }
        }
        // Picked up, and then some ask: the database takes a session only in this order.
        await prisma.$executeRaw`
            UPDATE "pm"."DelegateSession" s
               SET "status" = 'ACTIVE', "pickedUpAt" = s."createdAt" + interval '5 minutes', "lastSignAt" = s."createdAt" + interval '10 minutes'
             WHERE s."tenantId" = ${tenantId} AND s."endedAt" IS NULL AND ${draw(session, 33, 10)} > 0`;
        await prisma.$executeRaw`
            UPDATE "pm"."DelegateSession" s SET "status" = 'AWAITING_INPUT'
             WHERE s."tenantId" = ${tenantId} AND s."status" = 'ACTIVE' AND ${draw(session, 33, 10)} <= 3`;
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItem"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."DelegateSession"');
}

/** What the agents' items promise, as problems (none when they hold). */
export async function verifyDelegates(tenantId: string, slug: string): Promise<string[]> {
    const [n] = await prisma.$queryRaw<Array<Record<'open' | 'delegated' | 'agents' | 'live' | 'asking', number>>>`
        SELECT (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL AND "assigneeId" IS NOT NULL AND "stateCategory" NOT IN ('DONE', 'CANCELLED'))::int AS open,
               (SELECT count(*) FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "delegateAgentId" IS NOT NULL)::int AS delegated,
               (SELECT count(DISTINCT "delegateAgentId") FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId})::int AS agents,
               (SELECT count(*) FROM "pm"."DelegateSession" WHERE "tenantId" = ${tenantId} AND "endedAt" IS NULL)::int AS live,
               (SELECT count(*) FROM "pm"."DelegateSession" WHERE "tenantId" = ${tenantId} AND "waitsSince" IS NOT NULL)::int AS asking`;
    if (!n) return [`${slug}: the delegated items could not be read`];
    const problems: string[] = [];
    if (n.delegated === 0 || (n.open >= 1000 && Math.abs(n.delegated / n.open - DELEGATED_IN_1000 / 1000) > 0.02)) problems.push(`${slug} has ${n.delegated} delegated items for ${n.open} open assigned ones, about one in twenty expected`);
    if (n.agents > AGENTS) problems.push(`${slug} names ${n.agents} agents, at most ${AGENTS} expected`);
    if (n.live !== n.delegated) problems.push(`${slug} has ${n.live} live agent sessions for ${n.delegated} delegated items`);
    if (n.delegated >= 100 && (n.asking < n.live * 0.15 || n.asking > n.live * 0.45)) problems.push(`${slug} has ${n.asking} sessions that wait for an answer of ${n.live}, about three in ten expected`);
    return problems;
}

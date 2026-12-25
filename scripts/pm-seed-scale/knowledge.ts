/**
 * The PM scale seed's side of the knowledge index (Islestone module 6.5b2), so
 * the index run's reads, the marks of a write, a move's and a purge's lookups
 * and the nightly walk are planned on a workspace whose texts are in the index:
 *
 *   - every live item, page and comment has its row, settled, as on any day
 *     after the first fill;
 *   - one in a hundred of them has none (written while the index was closed),
 *     one in a hundred is due, and one in a hundred was built by an older
 *     revision.
 *
 * The rows alone: no passage and no vector, since the store is the Platform's
 * and its reads are planned with its own tables. Written once a workspace.
 */
import { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';
import { prisma } from '@/lib/prisma';

import { draw, idFrom } from './draws';

const IN_100 = { missing: 1, due: 1, outdated: 1 } as const;
/** Due over the last ten hours, a minute at a time. */
const DUE_MINUTES = 600;

const NO_KEY = Prisma.sql`NULL::text`;
/** The live texts, each with its row's three keys and the id its draws go by. */
const texts = (tenantId: string) => Prisma.sql`
    SELECT w."id", w."id" AS "workItemId", ${NO_KEY} AS "pageId", ${NO_KEY} AS "commentId" FROM "pm"."WorkItem" w WHERE w."tenantId" = ${tenantId} AND w."deletedAt" IS NULL
    UNION ALL
    SELECT p."id", ${NO_KEY}, p."id", ${NO_KEY} FROM "pm"."Page" p WHERE p."tenantId" = ${tenantId} AND p."deletedAt" IS NULL
    UNION ALL
    SELECT c."id", c."workItemId", c."pageId", c."id" FROM "pm"."PmComment" c WHERE c."tenantId" = ${tenantId} AND c."deletedAt" IS NULL`;

/** The knowledge rows of a workspace, written once, when it holds none. */
export async function ensureKnowledge(tenantId: string): Promise<void> {
    if (await prisma.knowledgeSource.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const id = Prisma.sql`t."id"`;
    const share = draw(id, 65, 100);
    const due = Prisma.sql`${share} BETWEEN ${IN_100.missing} AND ${IN_100.missing + IN_100.due - 1}`;
    const outdated = Prisma.sql`${share} BETWEEN ${IN_100.missing + IN_100.due} AND ${IN_100.missing + IN_100.due + IN_100.outdated - 1}`;
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.$executeRaw`
            INSERT INTO "pm"."KnowledgeSource" ("id", "tenantId", "workItemId", "pageId", "commentId", "dueAt", "indexedAt", "revision")
            SELECT ${idFrom(id, ':knowledge')}, ${tenantId}, t."workItemId", t."pageId", t."commentId",
                   CASE WHEN ${due} THEN now() - make_interval(mins => ${draw(id, 66, DUE_MINUTES)}) END,
                   now() - interval '1 day',
                   CASE WHEN ${outdated} THEN 'an-older-one' ELSE ${KNOWLEDGE_REVISION} END
              FROM (${texts(tenantId)}) t
             WHERE ${share} >= ${IN_100.missing}`;
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."KnowledgeSource"');
}

/** What the knowledge rows promise, as problems (none when they hold). */
export async function verifyKnowledge(tenantId: string, slug: string): Promise<string[]> {
    const [n] = await prisma.$queryRaw<Array<Record<'texts' | 'rows' | 'due' | 'outdated', number>>>`
        SELECT (SELECT count(*) FROM (${texts(tenantId)}) t)::int AS texts,
               count(*)::int AS rows,
               (count(*) FILTER (WHERE k."dueAt" IS NOT NULL))::int AS due,
               (count(*) FILTER (WHERE k."revision" <> ${KNOWLEDGE_REVISION}))::int AS outdated
          FROM "pm"."KnowledgeSource" k WHERE k."tenantId" = ${tenantId}`;
    if (!n || n.rows === 0) return [`${slug} holds no knowledge rows`];
    const off = Object.entries({ missing: n.texts - n.rows, due: n.due, outdated: n.outdated }).filter(([, rows]) => rows < n.texts * 0.004 || rows > n.texts * 0.02);
    return n.texts >= 5_000 && off.length > 0 ? [`${slug} has ${n.rows} knowledge rows for ${n.texts} texts, and ${off.map(([what, rows]) => `${rows} ${what}`).join(', ')}; about one in a hundred of each expected`] : [];
}

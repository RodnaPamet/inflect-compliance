/**
 * The scale seed's page references (Islestone module A26a; the text-page half
 * of Islestone's `scripts/seed-scale/references.ts`, its issue #137 and owner
 * decision 447, same licensor, its ratios), so "Mentioned in pages"
 * (`PageItemMentionRepository.pagesNaming`) and the chips' reads meet real
 * volume:
 *
 *   - about 30 % of the live pages name one to four work items, a project's
 *     page items of its project, a workspace page items of any, first seen
 *     after the page was made; one naming page in twelve names the workspace's
 *     "hot" item too (Islestone's canvases do that there), so the read is
 *     checked on an item many pages name;
 *   - about 10 % mention one or two people, each a writer other than the
 *     page's author.
 *
 * Written once a workspace, in bulk through the owning client; its draws come
 * from a stream of its own, so the pages' rows are the ones they were.
 */
import type { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { stream } from './random';

const DAY = 86_400_000;

export const REFERENCE_RATIOS = {
    /** Share of live pages naming work items, one to four each. */
    namingItems: 0.3,
    /** Share of the naming pages that name the hot item too. */
    namingHotItem: 1 / 12,
    /** Share of live pages mentioning people, one or two each. */
    mentioningPeople: 0.1,
} as const;

/** Every page reference of one workspace; written once, when it holds none. */
export async function ensurePageReferences(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if ((await prisma.pageItemMention.count({ where: { tenantId } })) > 0) return;
    const rng = stream(slug, 'page-references');
    const now = Date.now();
    const items = await prisma.$queryRaw<Array<{ id: string; projectId: string }>>`
        SELECT "id", "projectId" FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL ORDER BY "projectId", "number"`;
    const byProject = new Map<string, string[]>();
    for (const { id, projectId } of items) {
        const pool = byProject.get(projectId);
        if (pool) pool.push(id);
        else byProject.set(projectId, [id]);
    }
    const anywhere = [...byProject.values()].flat();
    const hot = anywhere[0]!;
    const pages = await prisma.page.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true, projectId: true, createdAt: true, createdByUserId: true }, take: 200_000 });

    const named: Prisma.PageItemMentionCreateManyInput[] = [];
    const people: Prisma.MentionCreateManyInput[] = [];
    for (const p of pages) {
        const seenAt = () => new Date(Math.min(now, p.createdAt.getTime() + rng.int(0, 20) * DAY));
        if (rng.chance(REFERENCE_RATIOS.namingItems)) {
            const pool = (p.projectId ? byProject.get(p.projectId) : anywhere) ?? [];
            const ids = new Set(rng.sample(pool, Math.min(pool.length, rng.int(1, 4))));
            if (rng.chance(REFERENCE_RATIOS.namingHotItem)) ids.add(hot);
            for (const workItemId of ids) named.push({ tenantId, pageId: p.id, workItemId, firstSeenAt: seenAt() });
        }
        if (rng.chance(REFERENCE_RATIOS.mentioningPeople)) {
            const others = writerIds.filter((id) => id !== p.createdByUserId);
            for (const mentionedUserId of rng.sample(others, Math.min(others.length, rng.int(1, 2)))) people.push({ id: rng.id(), tenantId, pageId: p.id, mentionedUserId, mentionedById: p.createdByUserId, createdAt: seenAt() });
        }
    }
    await runWithAuditContext({ tenantId, source: 'seed' }, () =>
        prisma.$transaction(
            async (tx) => {
                await tx.pageItemMention.createMany({ data: named });
                await tx.mention.createMany({ data: people });
            },
            { timeout: 120_000 },
        ),
    );
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PageItemMention"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Mention"');
}

/** The hot item: the one the most pages name. */
export async function mostNamedItem(tenantId: string): Promise<{ id: string; pages: number } | null> {
    const [row] = await prisma.$queryRaw<Array<{ id: string; n: bigint }>>`
        SELECT "workItemId" AS id, count(*) AS n FROM "pm"."PageItemMention" WHERE "tenantId" = ${tenantId} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`;
    return row ? { id: row.id, pages: Number(row.n) } : null;
}

/** What the reference rows promise, as problems (none when they hold). */
export async function verifyPageReferences(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const pages = await prisma.page.count({ where: { tenantId, deletedAt: null } });
    const naming = (await prisma.pageItemMention.groupBy({ by: ['pageId'], where: { tenantId } })).length;
    if (naming < pages * 0.2 || naming > pages * 0.4) problems.push(`${slug} has ${naming} pages naming work items of ${pages}`);
    const hot = await mostNamedItem(tenantId);
    if (pages > 500 && (hot?.pages ?? 0) < 10) problems.push(`${slug}'s most named item is on ${hot?.pages ?? 0} pages`);
    return problems;
}

/**
 * The PM scale seed's blocks relations (Islestone module A15; Islestone's
 * `scripts/seed-scale/plan.ts`, same licensor, its `RATIOS.blocksPerItem` and
 * `BLOCKS_WINDOW`): three live items in ten block a later item of their
 * project, at most two hundred places on (a quarter of the project, where that is
 * less: from further on a small one has no later item to block), so the timeline's reads and the walk of
 * what an item pushes meet real volume. Every edge goes from a lower number
 * to a higher one, so the graph has no cycle; an item with sub-items is a
 * summary (Islestone's decision 186) and carries none.
 */
import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { isAbout } from './draws';
import { stream } from './random';

const BLOCKS_PER_ITEM = 0.3;
const BLOCKS_WINDOW = 200;
const CHUNK = 2_000;

/** The relations of a workspace, written once, when it holds none. */
export async function seedRelations(tenantId: string, slug: string, createdByUserId: string): Promise<void> {
    if (await prisma.workItemRelation.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const items = await prisma.workItem.findMany({
        where: { tenantId, deletedAt: null, subItems: { none: {} } },
        orderBy: [{ project: { keyPrefix: 'asc' } }, { number: 'asc' }],
        select: { id: true, projectId: true },
    });
    const sizes = new Map<string, number>();
    for (const { projectId } of items) sizes.set(projectId, (sizes.get(projectId) ?? 0) + 1);
    const rng = stream(slug, 'relations');
    const rows: Array<{ tenantId: string; type: 'BLOCKS'; fromId: string; toId: string; createdByUserId: string }> = [];
    for (const [i, from] of items.entries()) {
        if (!rng.chance(BLOCKS_PER_ITEM)) continue;
        const to = items[i + rng.int(1, Math.min(BLOCKS_WINDOW, Math.ceil(sizes.get(from.projectId)! / 4)))];
        if (to && to.projectId === from.projectId) rows.push({ tenantId, type: 'BLOCKS', fromId: from.id, toId: to.id, createdByUserId });
    }
    await runWithAuditContext({ tenantId, source: 'seed' }, async () => {
        for (let at = 0; at < rows.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.workItemRelation.createMany({ data: rows.slice(at, at + CHUNK) });
        }
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."WorkItemRelation"');
}

/** What the relations promise, as problems (none when they hold). */
export async function verifyRelations(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const live = await prisma.workItem.count({ where: { tenantId, deletedAt: null, subItems: { none: {} } } });
    const edges = await prisma.workItemRelation.count({ where: { tenantId, type: 'BLOCKS' } });
    const expected = live * BLOCKS_PER_ITEM;
    if (!isAbout(edges, expected, 0.3)) problems.push(`${slug} has ${edges} blocks relations, about ${Math.round(expected)} expected`);
    const [back] = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM "pm"."WorkItemRelation" r
          JOIN "pm"."WorkItem" a ON a."id" = r."fromId" JOIN "pm"."WorkItem" b ON b."id" = r."toId"
         WHERE r."tenantId" = ${tenantId} AND (a."projectId" <> b."projectId" OR a."number" >= b."number")`;
    if (Number(back?.n ?? 0) > 0) problems.push(`${slug} has relations that do not climb within their project`);
    return problems;
}

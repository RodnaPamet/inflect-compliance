/**
 * The scale seed's pages (Islestone module A24; Islestone's
 * `scripts/seed-scale/pages.ts`, sub-phase 4.1a, same licensor, its ratios and
 * its tree plan), so the page-tree reads, the breadcrumb, the subtree walk and
 * the Deleted list meet real volume:
 *
 *   - **A project's tree**: one page per ten of its items, nested up to five
 *     deep: a twentieth of them top-level, the rest under an earlier page
 *     whose level is below five.
 *   - **The workspace's tree**: ten pages per project, nested the same way.
 *   - **Deleted pages**: about 3 % of the leaves, each its own delete group,
 *     a few days to a few weeks ago (inside the purge window).
 *   - Every page has its `PageContent` row with a body's plain-text projection
 *     (two to five sentences from `./text.ts`, encrypted by the client) and its
 *     search vector (A11d), through the seam's bulk path; the page search's
 *     plan checks meet real volume. No Yjs state: a seeded page opens empty in
 *     the editor. The work items and people they name are `./references.ts`
 *     (A26a), their comments `./page-comments.ts`.
 *
 * Written once a workspace, in bulk through the owning client, as the items
 * are; every draw comes from a named stream of its own, so the items' rows are
 * the ones they were.
 */
import type { Prisma } from '@prisma/client';

import { keysBetween } from '@/app-layer/domain/pm/fractional-index';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { SEED_BULK_MAX } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { stream, type Rng } from './random';
import { description, title } from './text';

const DAY = 86_400_000;

/** Islestone's `PAGE_RATIOS`, its 4.1a half. */
export const PAGE_RATIOS = {
    /** Pages in a project's tree per item of the project. */
    perItem: 0.1,
    /** Pages in the workspace's tree per project. */
    workspacePerProject: 10,
    /** Share of a tree's pages at its top level. */
    topLevel: 0.05,
    /** The deepest level the seed nests to (the product allows ten). */
    maxLevel: 5,
    /** Share of leaves deleted, each alone. */
    deletedLeaves: 0.03,
} as const;

interface PlannedPage {
    id: string;
    parentIndex: number | null;
    level: number;
}

/** A tree of `n` pages: parents always earlier, levels at most `maxLevel`. */
export function planPageTree(rng: Rng, n: number): PlannedPage[] {
    const out: PlannedPage[] = [];
    const roots = Math.max(1, Math.round(n * PAGE_RATIOS.topLevel));
    for (let i = 0; i < n; i++) {
        if (i < roots) {
            out.push({ id: rng.id(), parentIndex: null, level: 1 });
            continue;
        }
        // Prefer recent pages, so the tree grows deep rather than wide.
        let parentIndex = rng.int(Math.max(0, i - 25), i - 1);
        for (let tries = 0; tries < 8 && out[parentIndex]!.level >= PAGE_RATIOS.maxLevel; tries++) parentIndex = rng.int(0, i - 1);
        if (out[parentIndex]!.level >= PAGE_RATIOS.maxLevel) parentIndex = rng.int(0, roots - 1);
        out.push({ id: rng.id(), parentIndex, level: out[parentIndex]!.level + 1 });
    }
    return out;
}

interface TreeInput {
    tenantId: string;
    projectId: string | null;
    n: number;
    writerIds: readonly string[];
    now: Date;
}

/** The titles and the bodies come from streams of their own, so the trees are the ones they were. */
function treeRows(rng: Rng, titleRng: Rng, textRng: Rng, input: TreeInput): { pages: Prisma.PageCreateManyInput[]; contents: Prisma.PageContentCreateManyInput[] } {
    const planned = planPageTree(rng, input.n);
    // Sort keys per sibling group, in plan order.
    const groups = new Map<number | null, number[]>();
    planned.forEach((p, i) => groups.set(p.parentIndex, [...(groups.get(p.parentIndex) ?? []), i]));
    const keys = new Array<string>(planned.length);
    for (const members of groups.values()) {
        const k = keysBetween(null, null, members.length);
        members.forEach((index, j) => (keys[index] = k[j]!));
    }
    const hasChildren = new Set(planned.flatMap((p) => (p.parentIndex === null ? [] : [p.parentIndex])));
    const pages: Prisma.PageCreateManyInput[] = [];
    const contents: Prisma.PageContentCreateManyInput[] = [];
    planned.forEach((p, i) => {
        const createdAt = new Date(input.now.getTime() - rng.int(30, 400) * DAY);
        const deleted = !hasChildren.has(i) && rng.chance(PAGE_RATIOS.deletedLeaves);
        const deletedAt = deleted ? new Date(input.now.getTime() - rng.int(2, 25) * DAY) : null;
        // Two draws a title once took from this stream; kept, so every other row stays the one it was.
        rng.next();
        rng.next();
        pages.push({
            id: p.id,
            tenantId: input.tenantId,
            projectId: input.projectId,
            parentId: p.parentIndex === null ? null : planned[p.parentIndex]!.id,
            sortKey: keys[i]!,
            title: title(titleRng).slice(0, 200),
            createdByUserId: rng.pick(input.writerIds),
            createdAt,
            updatedAt: createdAt,
            ...(deleted ? { deletedAt, deletedByUserId: input.writerIds[0]!, deletionId: rng.id() } : {}),
        });
        contents.push({ id: rng.id(), pageId: p.id, tenantId: input.tenantId, plainText: description(textRng), updatedAt: createdAt });
    });
    return { pages, contents };
}

/** How many pages a project of `items` items, and a workspace of `projects` projects, holds. */
export const projectPages = (items: number) => Math.max(1, Math.round(items * PAGE_RATIOS.perItem));
export const workspacePages = (projects: number) => projects * PAGE_RATIOS.workspacePerProject;

/** Each live project's item count, by project id. */
async function itemsPerProject(tenantId: string): Promise<Array<{ id: string; items: number }>> {
    const projects = await prisma.project.findMany({ where: { tenantId, deletedAt: null }, orderBy: { keyPrefix: 'asc' }, select: { id: true, _count: { select: { workItems: true } } }, take: 100 });
    return projects.map((p) => ({ id: p.id, items: p._count.workItems }));
}

/** Every page of one workspace: each project's tree and the workspace's; written once, when it holds none. */
export async function ensurePages(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if ((await prisma.page.count({ where: { tenantId } })) > 0) return;
    const rng = stream(slug, 'pages');
    const titleRng = stream(slug, 'page-titles');
    const textRng = stream(slug, 'page-bodies');
    const now = new Date();
    const projects = await itemsPerProject(tenantId);
    const trees = [...projects.map((p) => ({ projectId: p.id as string | null, n: projectPages(p.items) })), { projectId: null, n: workspacePages(projects.length) }];
    await runWithAuditContext({ tenantId, source: 'seed' }, async () => {
        for (const tree of trees) {
            const { pages, contents } = treeRows(rng, titleRng, textRng, { tenantId, writerIds, now, ...tree });
            const sources = contents.map((c) => ({ pageId: c.pageId, commentId: null, plaintext: c.plainText ?? null }));
            // guardrail-allow: n+1 — one tree a transaction (its parent key is checked at commit), bounded by the projects.
            await prisma.$transaction(
                async (tx) => {
                    await tx.page.createMany({ data: pages });
                    await tx.pageContent.createMany({ data: contents });
                    for (let at = 0; at < sources.length; at += SEED_BULK_MAX) {
                        // guardrail-allow: n+1 — a bulk insert in chunks, once.
                        await PageSearchVectorRepository.insertBulkForSeed(tx, { tenantId }, sources.slice(at, at + SEED_BULK_MAX));
                    }
                },
                { timeout: 120_000 },
            );
        }
    });
    // The product's ids are cuids, which arrive in order and pack this index; the seed's are random and split it (39
    // pages for 29, enough at 10k for the page search's plan to read the whole table instead).
    await prisma.$executeRawUnsafe('REINDEX INDEX "pm"."Page_search_live_ids"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Page"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PageContent"');
}

/** What the page rows promise, as problems (none when they hold). */
export async function verifyPages(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const projects = await itemsPerProject(tenantId);
    const expected = projects.reduce((n, p) => n + projectPages(p.items), workspacePages(projects.length));
    const pages = await prisma.page.count({ where: { tenantId } });
    if (pages !== expected) problems.push(`${slug} has ${pages} pages, the seed ${expected}`);
    const contents = await prisma.pageContent.count({ where: { tenantId } });
    if (contents !== pages) problems.push(`${slug} has ${contents} page contents for ${pages} pages`);
    // A11d: one search vector a stored body, one a live page comment.
    const [vectors] = await prisma.$queryRaw<Array<{ bodies: bigint; comments: bigint; live: bigint }>>`
        SELECT count(*) FILTER (WHERE "commentId" IS NULL) AS bodies, count("commentId") AS comments,
               (SELECT count(*) FROM "pm"."PmComment" WHERE "tenantId" = ${tenantId} AND "pageId" IS NOT NULL AND "deletedAt" IS NULL) AS live
          FROM "pm"."PageSearchVector" WHERE "tenantId" = ${tenantId}`;
    if (Number(vectors?.bodies ?? 0) !== contents || vectors?.comments !== vectors?.live) {
        problems.push(`${slug} has ${vectors?.bodies ?? 0} page and ${vectors?.comments ?? 0} page comment vectors, not ${contents} and ${vectors?.live ?? 0}`);
    }
    const strays = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM "pm"."Page" c JOIN "pm"."Page" p ON p."id" = c."parentId"
         WHERE c."tenantId" = ${tenantId} AND p."projectId" IS DISTINCT FROM c."projectId"`;
    if (Number(strays[0]?.n ?? 0) > 0) problems.push(`${slug} has pages outside their parent's tree`);
    if (projects.length > 1) {
        const nested = await prisma.page.count({ where: { tenantId, parentId: { not: null } } });
        if (nested < pages * 0.8) problems.push(`${slug} has ${nested} nested pages of ${pages}`);
        const deleted = await prisma.page.count({ where: { tenantId, deletedAt: { not: null } } });
        // Of the hundred and forty pages of a small workspace, none may have been drawn.
        if (deleted === 0 && pages >= 500) problems.push(`${slug} has no deleted page`);
    }
    return problems;
}

/**
 * The scale seed's page comments (Islestone module A26b; the comments of
 * Islestone's `scripts/seed-scale/pages.ts`, its issue #137 and owner decision
 * 525, same licensor, its ratios): a fifth of the live pages carry one or two
 * comments, and the workspace's first live page (by id) carries
 * `PAGE_COMMENTS_MAX` + 20 more, past what the panel's read returns, so "a
 * page's comments" is plan-checked at its bound.
 *
 * Written once a workspace, through the client, which encrypts each body under
 * the workspace's own key; its draws come from streams of its own. Each has its
 * search vector (A11d), through the seam's bulk path.
 */
import type { Prisma } from '@prisma/client';

import { PAGE_COMMENTS_MAX } from '@/app-layer/repositories/pm/PageCommentRepository';
import { PageSearchVectorRepository, type PageSearchVectorSource } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { stream } from './random';
import { commentBody } from './text';

const DAY = 86_400_000;
const CHUNK = 1_000;

export const PAGE_COMMENT_RATIOS = {
    /** Share of live pages with comments, one or two each. */
    commented: 0.2,
    /** Comments added to the busy page. */
    busyPage: PAGE_COMMENTS_MAX + 20,
} as const;

const paragraph = (text: string) => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

/** Every page comment of one workspace; written once, when it holds none. */
export async function ensurePageComments(tenantId: string, slug: string, writerIds: readonly string[]): Promise<void> {
    if ((await prisma.pmComment.count({ where: { tenantId, pageId: { not: null } } })) > 0) return;
    const rng = stream(slug, 'page-comments');
    const idRng = stream(slug, 'page-comment-ids');
    const textRng = stream(slug, 'page-comment-texts');
    const now = Date.now();
    const pages = await prisma.page.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true, createdAt: true }, take: 200_000 });
    const data: Prisma.PmCommentCreateManyInput[] = [];
    const sources: Array<PageSearchVectorSource & { plaintext: string }> = [];
    const add = (page: { id: string; createdAt: Date }, k: number, after: number) => {
        const text = `${commentBody(textRng)} (${k + 1}: ${rng.int(100, 999)})`;
        const id = idRng.id();
        sources.push({ pageId: page.id, commentId: id, plaintext: text });
        data.push({ id, tenantId, pageId: page.id, authorUserId: rng.pick(writerIds), body: text, bodyJson: paragraph(text), createdAt: new Date(Math.min(now, page.createdAt.getTime() + after)) });
    };
    for (const page of pages) {
        const n = rng.chance(PAGE_COMMENT_RATIOS.commented) ? rng.int(1, 2) : 0;
        for (let k = 0; k < n; k++) add(page, k, rng.int(0, 20) * DAY + k * 60_000);
    }
    // The busy page's are written in the order of their times, a few minutes apart, as people write them (Islestone's seed).
    if (pages[0]) for (let k = 0; k < PAGE_COMMENT_RATIOS.busyPage; k++) add(pages[0], k, (k + 1) * 7 * 60_000);
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        for (let at = 0; at < data.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.pmComment.createMany({ data: data.slice(at, at + CHUNK) });
            await PageSearchVectorRepository.insertBulkForSeed(prisma, { tenantId }, sources.slice(at, at + CHUNK));
        }
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PmComment"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."PageSearchVector"');
}

/** The busy page: the one with the most comments. */
export async function busiestPage(tenantId: string): Promise<{ id: string; comments: number } | null> {
    const [row] = await prisma.$queryRaw<Array<{ id: string; n: bigint }>>`
        SELECT "pageId" AS id, count(*) AS n FROM "pm"."PmComment" WHERE "tenantId" = ${tenantId} AND "pageId" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1`;
    return row ? { id: row.id, comments: Number(row.n) } : null;
}

/** What the comment rows promise, as problems (none when they hold). */
export async function verifyPageComments(tenantId: string, slug: string): Promise<string[]> {
    const busy = await busiestPage(tenantId);
    return (busy?.comments ?? 0) < PAGE_COMMENT_RATIOS.busyPage ? [`${slug}'s busiest page holds ${busy?.comments ?? 0} comments`] : [];
}

/**
 * The work items a PM page's body names (Islestone module A26a, A30a; Islestone's
 * `PageItemMentionRepository`, sub-phases 4.1c and 4.2c, same licensor; its ADR
 * 0006 "Item mention", owner decisions 353 and 392): the projection behind an
 * item's "Mentioned in pages and canvases". Written only by the collaboration server's store path
 * from the validated content (`replaceForPage`); read by
 * `GET /pm/work-items/:id/pages` (`pagesNaming`). Every query filters by
 * `tenantId`.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { ofTheWorkspace, projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** A page names at most this many items (the projection's own bound). */
export const MAX_PAGE_ITEM_MENTIONS = 500;

export class PageItemMentionRepository {
    /**
     * Make the page's rows the items it names now: the ids that are work items
     * of the workspace (any other id is dropped: a stale or forged id names
     * nothing), new ones stamped `firstSeenAt`, the dropped ones removed.
     */
    static async replaceForPage(db: PrismaTx, ctx: Ctx, pageId: string, workItemIds: readonly string[]): Promise<{ added: number; removed: number }> {
        const ids = [...new Set(workItemIds)].slice(0, MAX_PAGE_ITEM_MENTIONS);
        const removed = await db.pageItemMention.deleteMany({
            where: { tenantId: ctx.tenantId, pageId, ...(ids.length > 0 ? { workItemId: { notIn: ids } } : {}) },
        });
        if (ids.length === 0) return { added: 0, removed: removed.count };
        // One statement: only ids that are this workspace's items (deleted ones too:
        // a restore brings the chip back), each once.
        const added = await db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."PageItemMention" ("tenantId", "pageId", "workItemId")
            SELECT w."tenantId", ${pageId}, w."id"
              FROM "pm"."WorkItem" w
             WHERE w."tenantId" = ${ctx.tenantId} AND w."id" = ANY(${ids}::text[])
            ON CONFLICT DO NOTHING`);
        return { added, removed: removed.count };
    }

    /**
     * The live pages that name a work item and the caller may read (a
     * workspace page, or a page of a visible live project; its decision 342),
     * newest first, at most `take`. Served by
     * `PageItemMention_tenantId_workItemId_idx`.
     */
    static async pagesNaming(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, workItemId: string, take: number) {
        return db.pageItemMention.findMany({
            where: {
                tenantId: ctx.tenantId,
                workItemId,
                page: { tenantId: ctx.tenantId, deletedAt: null, OR: [...ofTheWorkspace(v), { project: projectRowVisibilityWhere(v, { includeArchived: true }) }] },
            },
            orderBy: [{ firstSeenAt: 'desc' }, { pageId: 'asc' }],
            take,
            select: { firstSeenAt: true, page: { select: { id: true, title: true, projectId: true, kind: true } } },
        });
    }
}

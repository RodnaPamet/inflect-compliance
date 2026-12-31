/**
 * The PM module's texts as the knowledge index reads them (Islestone module
 * 6.5b1), decrypted by the client's extension: live records, by id.
 *
 * For the index alone, never for a person: these reads ask nobody's visibility.
 * What a person sees of a passage is decided by the module's `cite`
 * (`src/lib/modules/pm/knowledge-sources.ts`), which asks for it.
 *
 * What became of their project is not asked. An archived or a deleted project's
 * records are found by nobody while it is so, which `cite` sees to, and keep
 * their passages, so unarchiving or restoring it finds them again at once: a
 * project holds up to a hundred thousand records, and neither act may write a
 * row for each or have them embedded again. The purge of a deleted project
 * removes their passages (`knowledge-records.ts`).
 *
 * `hold` locks the record that carries the project, `FOR KEY SHARE` in id
 * order, before it is read: `projectId` is in a unique key of `WorkItem` and of
 * `Page`, and every move takes its rows `FOR UPDATE`, so the project read here
 * stands until the transaction ends. It delays no edit of a title or a text.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

interface ReadOptions {
    hold?: boolean;
}

/** An item that is not deleted itself. */
const LIVE_ITEM: Prisma.WorkItemWhereInput = { deletedAt: null };
/** A page that is not deleted itself. */
const LIVE_PAGE: Prisma.PageWhereInput = { deletedAt: null };

export class KnowledgeTextRepository {
    static async workItems(
        db: PrismaTx,
        ctx: Ctx,
        ids: readonly string[],
        { hold }: ReadOptions = {},
    ): Promise<Array<{ id: string; projectId: string; title: string; description: string | null }>> {
        if (ids.length === 0) return [];
        if (hold) {
            await db.$queryRaw`
                SELECT "id" FROM pm."WorkItem"
                 WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...ids]}::text[])
                 ORDER BY "id"
                   FOR KEY SHARE`;
        }
        return db.workItem.findMany({
            where: { ...LIVE_ITEM, tenantId: ctx.tenantId, id: { in: [...ids] } },
            take: ids.length,
            select: { id: true, projectId: true, title: true, description: true },
        });
    }

    /** A canvas is a page: its body is its shapes' texts. */
    static async pages(
        db: PrismaTx,
        ctx: Ctx,
        ids: readonly string[],
        { hold }: ReadOptions = {},
    ): Promise<Array<{ id: string; projectId: string | null; title: string; plainText: string | null }>> {
        if (ids.length === 0) return [];
        if (hold) {
            await db.$queryRaw`
                SELECT "id" FROM pm."Page"
                 WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...ids]}::text[])
                 ORDER BY "id"
                   FOR KEY SHARE`;
        }
        const rows = await db.page.findMany({
            where: { ...LIVE_PAGE, tenantId: ctx.tenantId, id: { in: [...ids] } },
            take: ids.length,
            select: { id: true, projectId: true, title: true, content: { select: { plainText: true } } },
        });
        return rows.map(({ content, ...page }) => ({ ...page, plainText: content?.plainText ?? null }));
    }

    /** Live comments on live items; what is held is the item. */
    static async itemComments(db: PrismaTx, ctx: Ctx, ids: readonly string[], { hold }: ReadOptions = {}): Promise<Array<{ id: string; projectId: string; body: string }>> {
        if (ids.length === 0) return [];
        if (hold) {
            await db.$queryRaw`
                SELECT w."id" FROM pm."WorkItem" w
                 WHERE w."tenantId" = ${ctx.tenantId}
                   AND w."id" IN (SELECT c."workItemId" FROM pm."PmComment" c WHERE c."tenantId" = ${ctx.tenantId} AND c."id" = ANY(${[...ids]}::text[]))
                 ORDER BY w."id"
                   FOR KEY SHARE OF w`;
        }
        const rows = await db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, workItem: LIVE_ITEM },
            take: ids.length,
            select: { id: true, body: true, workItem: { select: { projectId: true } } },
        });
        return rows.flatMap((r) => (r.workItem ? [{ id: r.id, projectId: r.workItem.projectId, body: r.body }] : []));
    }

    /** Live comments on live pages; what is held is the page. */
    static async pageComments(db: PrismaTx, ctx: Ctx, ids: readonly string[], { hold }: ReadOptions = {}): Promise<Array<{ id: string; projectId: string | null; body: string }>> {
        if (ids.length === 0) return [];
        if (hold) {
            await db.$queryRaw`
                SELECT p."id" FROM pm."Page" p
                 WHERE p."tenantId" = ${ctx.tenantId}
                   AND p."id" IN (SELECT c."pageId" FROM pm."PmComment" c WHERE c."tenantId" = ${ctx.tenantId} AND c."id" = ANY(${[...ids]}::text[]))
                 ORDER BY p."id"
                   FOR KEY SHARE OF p`;
        }
        const rows = await db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, page: LIVE_PAGE },
            take: ids.length,
            select: { id: true, body: true, page: { select: { projectId: true } } },
        });
        return rows.flatMap((r) => (r.page ? [{ id: r.id, projectId: r.page.projectId, body: r.body }] : []));
    }

    /** Every day these live records say of themselves, by record: when they were written and changed, and an item's own dates. */
    static async daysOf(db: PrismaTx, ctx: Ctx, ids: { readonly items: readonly string[]; readonly pages: readonly string[]; readonly comments: readonly string[] }): Promise<ReadonlyMap<string, Date[]>> {
        const among = (of: readonly string[]) => ({ where: { tenantId: ctx.tenantId, id: { in: [...of] }, deletedAt: null }, take: of.length });
        const written = { id: true, createdAt: true, updatedAt: true } as const;
        const rows = await Promise.all([
            ids.items.length === 0
                ? []
                : db.workItem.findMany({ ...among(ids.items), select: { ...written, startDate: true, dueDate: true, startedAt: true, completedAt: true, cancelledAt: true } }),
            ids.pages.length === 0 ? [] : db.page.findMany({ ...among(ids.pages), select: written }),
            ids.comments.length === 0 ? [] : db.pmComment.findMany({ ...among(ids.comments), select: written }),
        ]);
        return new Map(rows.flat().map((row) => [row.id, Object.values(row).filter((day): day is Date => day instanceof Date)]));
    }

    /** Which record each of these live comments is on: an item or a page. Its text is not read. */
    static async commentRecords(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Array<{ id: string; workItemId: string | null; pageId: string | null }>> {
        if (ids.length === 0) return [];
        return db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null },
            take: ids.length,
            select: { id: true, workItemId: true, pageId: true },
        });
    }
}

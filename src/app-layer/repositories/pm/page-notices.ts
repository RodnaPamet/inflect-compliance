/**
 * The `page` change notices (Islestone modules A24 and 8.4b): one notice per page,
 * with the project whose tree it is in, so that it reaches whoever may see that
 * project and nobody else (`noticeReaches`). A writer knows its pages by id, so the
 * project is read before the commit, in one statement for each operation.
 */
import type { PrismaTx } from '@/lib/db-context';
import { rowNotices, type RowIntent, type RowResolver } from '@/lib/pm/live/collector';
import type { ChangeNotice, PageNoticeOp } from '@/lib/pm/live/notice-schema';

/** A page's notice; no project is the workspace's own tree. */
export const pageNotice = (op: PageNoticeOp, pageId: string, projectId: string | null): ChangeNotice => ({ kind: 'page', op, pageId, ...(projectId ? { projectId } : {}) });

const pagesOf =
    (op: PageNoticeOp): RowResolver =>
    async (db, tenantId, ids) => {
        const rows = (await (db as unknown as PrismaTx).$queryRaw`
            SELECT "id", "projectId" FROM "pm"."Page" WHERE "tenantId" = ${tenantId} AND "id" = ANY(${[...ids]}::text[]) ORDER BY "id"`) as Array<{ id: string; projectId: string | null }>;
        return rows.map((r) => pageNotice(op, r.id, r.projectId));
    };

/** One resolver for each operation: the collector asks each once a transaction. */
const PAGES: Readonly<Record<PageNoticeOp, RowResolver>> = { delete: pagesOf('delete'), move: pagesOf('move'), scope: pagesOf('scope'), comments: pagesOf('comments'), attachments: pagesOf('attachments') };

/** The notices of pages a write knows by id. */
export const pageNotices = (op: PageNoticeOp, ids: readonly string[]): RowIntent[] => rowNotices(PAGES[op], ids);

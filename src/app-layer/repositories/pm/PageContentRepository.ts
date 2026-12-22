/**
 * A page's content row (Islestone module A25; Islestone's
 * `PageContentRepository.ts`, sub-phase 4.1b, same licensor; its ADR 0005
 * §6.4 and §6.6, owner decisions 345 and 346).
 *
 * The ONE writer of `PageContent`'s state and projections: `store` is called
 * only by the collaboration server's store path (`storePageContent` in
 * `src/app-layer/usecases/pm/page-content-store.ts`), and
 * `tests/guards/pm-page-content-write-seam.test.ts` holds that. A page's
 * create writes the row empty (`PageRepository.create`); the purge's cascade
 * deletes it; nothing else touches it.
 *
 * The state is the encoded Yjs update, base64 text; the encryption extension
 * encrypts it and both projections on write and decrypts them on read, and
 * the key-rotation sweeps re-wrap them like any manifest field. Every query
 * filters by `tenantId` (row-level security also scopes it).
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

export interface StoredPageContent {
    /** The encoded Yjs state, base64; `null` while never stored. */
    yjsState: string | null;
    stateBytes: number;
}

export interface PageContentWrite {
    /** The encoded Yjs state, base64. */
    yjsState: string;
    stateBytes: number;
    /** The projections, when they validated; `null` keeps the stored ones (never an unvalidated projection). */
    projections: { contentJson: string; plainText: string; schemaRevision: number } | null;
    at: Date;
}

export class PageContentRepository {
    /** The stored state of a page (a deleted page's included: the server loads what was stored). */
    static async read(db: PrismaTx, ctx: Ctx, pageId: string): Promise<StoredPageContent | null> {
        return db.pageContent.findFirst({
            where: { pageId, tenantId: ctx.tenantId },
            select: { yjsState: true, stateBytes: true },
        });
    }

    /** The stored document projection of a page: what a reader is shown when the editor cannot be reached. */
    static async readProjection(db: PrismaTx, ctx: Ctx, pageId: string): Promise<{ contentJson: string | null } | null> {
        return db.pageContent.findFirst({ where: { pageId, tenantId: ctx.tenantId }, select: { contentJson: true } });
    }

    /**
     * Write a store: the state, its size and, when given, the projections and
     * their revision; and stamp the page's `contentUpdatedAt`. Returns `false`
     * when the page is gone (purged under an open document).
     */
    static async store(db: PrismaTx, ctx: Ctx, pageId: string, write: PageContentWrite): Promise<boolean> {
        const changed = await db.pageContent.updateMany({
            where: { pageId, tenantId: ctx.tenantId },
            data: {
                yjsState: write.yjsState,
                stateBytes: write.stateBytes,
                ...(write.projections
                    ? {
                          contentJson: write.projections.contentJson,
                          plainText: write.projections.plainText,
                          schemaRevision: write.projections.schemaRevision,
                      }
                    : {}),
            },
        });
        if (changed.count === 0) return false;
        await db.page.updateMany({ where: { id: pageId, tenantId: ctx.tenantId }, data: { contentUpdatedAt: write.at } });
        return true;
    }
}

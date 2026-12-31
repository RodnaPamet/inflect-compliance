/**
 * A page's content row (Islestone module A25; Islestone's
 * `PageContentRepository.ts`, sub-phase 4.1b, same licensor; its ADR 0005
 * §6.4 and §6.6, owner decisions 345 and 346).
 *
 * The ONE writer of `PageContent`'s state and projections: `store` is called
 * only by the collaboration server's store paths (`storePageContent` in
 * `src/app-layer/usecases/pm/page-content-store.ts` for a text page,
 * `storeCanvasContent` in `canvas-content-store.ts` for a canvas), and
 * `tests/guards/pm-page-content-write-seam.test.ts` holds that. A page's
 * create writes the row empty (`PageRepository.create`); the purge's cascade
 * deletes it; nothing else touches it.
 *
 * The state is the encoded Yjs update, base64 text; the encryption extension
 * encrypts it and both projections on write and decrypts them on read, and
 * the key-rotation sweeps re-wrap them like any manifest field. Every query
 * filters by `tenantId` (row-level security also scopes it).
 *
 * The store also keeps the notes the page's versions are planned from (A27a):
 * `lockForStore` locks the row first and reads what the previous store left.
 */
import { Prisma, type CanvasKind, type PageKind } from '@prisma/client';

import { ofTheWorkspace, projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { SEARCH_ROW_CAP } from '@/lib/pm/search/query';

import { markKnowledge, pageTexts } from './knowledge-marks';

type Ctx = Pick<RequestContext, 'tenantId'>;

export interface StoredPageContent {
    /** Whose schema the state is read through. */
    kind: PageKind;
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
    /** False: the page's `contentUpdatedAt` stays (a saved version that changed no content, A27a). */
    touchPage: boolean;
    /** The versions' notes after this store (A27a); of either kind (A30b). */
    versioning: { editingSince: Date | null; contributorIds: string[] };
}

/** What the previous store left, read under the row's lock (A27a). */
export interface LockedPageContent {
    /** A text page or a canvas (A29a): each has its own store path. */
    kind: PageKind;
    contentJson: string | null;
    /** The Yjs state, base64, when the caller asked for it (a canvas's store, A30b); null otherwise. */
    state: string | null;
    schemaRevision: number;
    editingSince: Date | null;
    contributorIds: string[];
    /** When the previous store was written (`Page.contentUpdatedAt`); `null` before the first. */
    prevStoreAt: Date | null;
}

export class PageContentRepository {
    /** The stored state of a page (a deleted page's included: the server loads what was stored). */
    static async read(db: PrismaTx, ctx: Ctx, pageId: string): Promise<StoredPageContent | null> {
        const row = await db.pageContent.findFirst({
            where: { pageId, tenantId: ctx.tenantId },
            select: { yjsState: true, stateBytes: true, page: { select: { kind: true } } },
        });
        return row && { yjsState: row.yjsState, stateBytes: row.stateBytes, kind: row.page.kind };
    }

    /** A canvas's own kind (A34d); null on a text page, and on one that is gone. It never changes, so a store may read it before it takes the row's lock. */
    static async canvasKindOf(db: PrismaTx, ctx: Ctx, pageId: string): Promise<CanvasKind | null> {
        const row = await db.page.findFirst({ where: { id: pageId, tenantId: ctx.tenantId }, select: { canvasKind: true } });
        return row?.canvasKind ?? null;
    }

    /**
     * Lock the page's content row and read what the previous store left. The
     * store path calls it first, so two stores of a page never plan versions
     * from the same content. `null` when the page is gone. `withState` reads
     * the state too (a canvas's store, A30b: its versions keep one).
     */
    static async lockForStore(db: PrismaTx, ctx: Ctx, pageId: string, withState = false): Promise<LockedPageContent | null> {
        const locked = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT c."id" FROM "pm"."PageContent" c
             WHERE c."tenantId" = ${ctx.tenantId} AND c."pageId" = ${pageId}
               FOR UPDATE`);
        if (locked.length === 0) return null;
        const row = await db.pageContent.findFirst({
            where: { pageId, tenantId: ctx.tenantId },
            select: { contentJson: true, yjsState: withState, schemaRevision: true, editingSince: true, contributorIds: true, page: { select: { contentUpdatedAt: true, kind: true } } },
        });
        if (!row) return null;
        const { page, yjsState, ...content } = row;
        return { ...content, state: yjsState ?? null, kind: page.kind, prevStoreAt: page.contentUpdatedAt };
    }

    /** The stored document projection of a page: what a reader is shown when the editor cannot be reached, and a version's "Current". */
    static async readProjection(db: PrismaTx, ctx: Ctx, pageId: string): Promise<{ contentJson: string | null } | null> {
        return db.pageContent.findFirst({ where: { pageId, tenantId: ctx.tenantId }, select: { contentJson: true } });
    }

    /**
     * Write a store: the state, its size and, when given, the projections and
     * their revision, and the versions' notes; and stamp the page's
     * `contentUpdatedAt` unless the content did not change. Returns `false`
     * when the page is gone (purged under an open document).
     */
    static async store(db: PrismaTx, ctx: Ctx, pageId: string, write: PageContentWrite): Promise<boolean> {
        const changed = await db.pageContent.updateMany({
            where: { pageId, tenantId: ctx.tenantId },
            data: {
                yjsState: write.yjsState,
                stateBytes: write.stateBytes,
                editingSince: write.versioning.editingSince,
                contributorIds: write.versioning.contributorIds,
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
        // Its text is the projection: a store that keeps the old one changed nothing to find.
        if (write.projections) markKnowledge(db, ctx, { sources: pageTexts([pageId]) });
        if (!write.touchPage) return true;
        await db.page.updateMany({ where: { id: pageId, tenantId: ctx.tenantId }, data: { contentUpdatedAt: write.at } });
        return true;
    }

    /**
     * One page of the search rebuild's walk (A11d): the page ids of the next
     * `size` stored bodies after `afterPageId`, in id order
     * (`PageContent_tenantId_pageId_idx`), deleted pages included, so a restore
     * needs no rebuild.
     */
    static async storedBodyPage(db: PrismaTx, ctx: Ctx, afterPageId: string | null, size: number): Promise<{ ids: string[]; next: string | null }> {
        const rows = await db.$queryRaw<Array<{ pageId: string }>>(Prisma.sql`
            SELECT c."pageId"
              FROM "pm"."PageContent" c
             WHERE c."tenantId" = ${ctx.tenantId}
               AND c."plainText" IS NOT NULL
               ${afterPageId === null ? Prisma.empty : Prisma.sql`AND c."pageId" > ${afterPageId}`}
             ORDER BY c."pageId" ASC
             LIMIT ${size}`);
        const ids = rows.map((r) => r.pageId);
        return { ids, next: ids.length === size ? ids[ids.length - 1]! : null };
    }

    /** How many bytes each page's projections take as stored, read without the text (the export's pages, 8.3a). */
    static async storedBytes(db: PrismaTx, ctx: Ctx, pageIds: readonly string[]): Promise<Map<string, number>> {
        if (pageIds.length === 0) return new Map();
        const rows = await db.$queryRaw<{ id: string; bytes: number }[]>`
            SELECT "pageId" AS "id", (COALESCE(octet_length("contentJson"), 0) + COALESCE(octet_length("plainText"), 0))::int AS "bytes"
              FROM "pm"."PageContent" WHERE "tenantId" = ${ctx.tenantId} AND "pageId" = ANY(${[...pageIds]})`;
        return new Map(rows.map((r) => [r.id, r.bytes]));
    }

    /**
     * The decrypted plain-text projections of `pageIds`, deleted pages
     * included: the search rebuild's source, fed only to the search seam,
     * never to a person. At most `pageIds.length`.
     */
    static async plainTexts(db: PrismaTx, ctx: Ctx, pageIds: readonly string[]): Promise<Map<string, string | null>> {
        if (pageIds.length === 0) return new Map();
        const rows = await db.pageContent.findMany({
            where: { tenantId: ctx.tenantId, pageId: { in: [...pageIds] } },
            take: pageIds.length,
            select: { pageId: true, plainText: true },
        });
        return new Map(rows.map((r) => [r.pageId, r.plainText] as const));
    }

    /**
     * The texts a search's body snippets are built from (A11d): the plain-text
     * projections of the live pages among `pageIds` in a tree the caller reads,
     * as the search reads trees.
     */
    static async searchSnippetTexts(db: PrismaTx, ctx: Ctx, v: ProjectVisibility, pageIds: readonly string[]): Promise<Map<string, string>> {
        if (pageIds.length === 0) return new Map();
        const rows = await db.pageContent.findMany({
            where: {
                tenantId: ctx.tenantId,
                pageId: { in: [...pageIds] },
                page: { deletedAt: null, OR: [...ofTheWorkspace(v), { project: projectRowVisibilityWhere(v) }] },
            },
            take: SEARCH_ROW_CAP,
            select: { pageId: true, plainText: true },
        });
        return new Map(rows.flatMap((r) => (r.plainText ? [[r.pageId, r.plainText] as const] : [])));
    }
}

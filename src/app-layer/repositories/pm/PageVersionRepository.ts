/**
 * A PM page's versions (Islestone module A27a; Islestone's
 * `PageVersionRepository.ts`, sub-phase 4.1e, same licensor; its owner
 * decisions 348 and 349).
 *
 * The ONE module that touches `PageVersion`
 * (`tests/guards/pm-page-version-write-seam.test.ts`): `insert` is called only
 * by the collaboration server's store paths (`writePlannedVersions`), in the
 * store's own transaction under the content row's lock, and `deleteAutomatic`
 * only by the compaction (`compactWorkspacePageVersions`). A version is
 * write-once (the trigger `page_version_write_once`). `contentJson` and a
 * canvas's `yjsState` (A30b) are in the encryption manifest: the extension
 * encrypts them on insert and decrypts them on read; only a restore reads the
 * state. Every query filters by `tenantId` (row-level security also scopes it).
 */
import { Prisma, type PageVersionOrigin } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** A page's version list shows at most this many, newest first. */
export const PAGE_VERSIONS_TAKE = 200;
/** A compaction pass reads at most this many automatic versions of one page. */
export const PAGE_VERSIONS_COMPACT_READ = 2_000;

export interface PageVersionMeta {
    id: string;
    number: number;
    origin: PageVersionOrigin;
    name: string | null;
    schemaRevision: number;
    createdByUserId: string | null;
    contributorIds: string[];
    createdAt: Date;
}

const META = {
    id: true,
    number: true,
    origin: true,
    name: true,
    schemaRevision: true,
    createdByUserId: true,
    contributorIds: true,
    createdAt: true,
} as const;

export interface PageVersionInsert {
    origin: PageVersionOrigin;
    contentJson: string;
    /** A canvas's Yjs state, base64; null on a text page. */
    yjsState: string | null;
    schemaRevision: number;
    name: string | null;
    createdByUserId: string | null;
    contributorIds: string[];
    createdAt: Date;
}

export class PageVersionRepository {
    /** The newest version of a page (its content and time), for the store's plan. */
    static async newest(db: PrismaTx, ctx: Ctx, pageId: string): Promise<{ number: number; contentJson: string; createdAt: Date } | null> {
        return db.pageVersion.findFirst({
            where: { tenantId: ctx.tenantId, pageId },
            orderBy: { number: 'desc' },
            select: { number: true, contentJson: true, createdAt: true },
        });
    }

    /**
     * Insert the store's planned versions, numbered after the newest (the
     * caller holds the content row's lock, so the numbers are its alone).
     */
    static async insert(db: PrismaTx, ctx: Ctx, pageId: string, after: number, versions: readonly PageVersionInsert[]): Promise<Array<{ id: string; number: number }>> {
        const out: Array<{ id: string; number: number }> = [];
        let number = after;
        for (const v of versions) {
            number += 1;
            // guardrail-allow: n+1 — at most three versions a store, each needing its own encrypted write.
            const row = await db.pageVersion.create({
                data: {
                    tenantId: ctx.tenantId,
                    pageId,
                    number,
                    origin: v.origin,
                    name: v.name,
                    contentJson: v.contentJson,
                    yjsState: v.yjsState,
                    schemaRevision: v.schemaRevision,
                    createdByUserId: v.createdByUserId,
                    contributorIds: v.contributorIds,
                    createdAt: v.createdAt,
                },
                select: { id: true, number: true },
            });
            out.push(row);
        }
        return out;
    }

    /** A page's versions, newest first, without their content. */
    static async list(db: PrismaTx, ctx: Ctx, pageId: string, take: number): Promise<PageVersionMeta[]> {
        return db.pageVersion.findMany({
            where: { tenantId: ctx.tenantId, pageId },
            orderBy: { number: 'desc' },
            take,
            select: META,
        });
    }

    /** Whether the page holds this version. */
    static async exists(db: PrismaTx, ctx: Ctx, pageId: string, versionId: string): Promise<boolean> {
        return (await db.pageVersion.findFirst({ where: { tenantId: ctx.tenantId, pageId, id: versionId }, select: { id: true } })) !== null;
    }

    /** One version of a page, with its content. */
    static async get(db: PrismaTx, ctx: Ctx, pageId: string, versionId: string): Promise<(PageVersionMeta & { contentJson: string }) | null> {
        return db.pageVersion.findFirst({
            where: { tenantId: ctx.tenantId, pageId, id: versionId },
            select: { ...META, contentJson: true },
        });
    }

    /** One version of a page as a restore reads it: its content and, on a canvas, its state. */
    static async getForRestore(db: PrismaTx, ctx: Ctx, pageId: string, versionId: string): Promise<{ id: string; number: number; contentJson: string; yjsState: string | null } | null> {
        return db.pageVersion.findFirst({
            where: { tenantId: ctx.tenantId, pageId, id: versionId },
            select: { id: true, number: true, contentJson: true, yjsState: true },
        });
    }

    /** The export's versions (8.3a): the ids of a page of them, in the order of `id`. */
    static async exportIds(db: PrismaTx, ctx: Ctx, where: Prisma.PageVersionWhereInput, take: number): Promise<string[]> {
        return (await db.pageVersion.findMany({ where: { AND: [{ tenantId: ctx.tenantId }, where] }, select: { id: true }, orderBy: { id: 'asc' }, take })).map((r) => r.id);
    }

    /** How many bytes each version's content takes as stored, read without the text. */
    static async storedBytes(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Map<string, number>> {
        if (ids.length === 0) return new Map();
        const rows = await db.$queryRaw<{ id: string; bytes: number }[]>`
            SELECT "id", octet_length("contentJson")::int AS "bytes"
              FROM "pm"."PageVersion" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...ids]})`;
        return new Map(rows.map((r) => [r.id, r.bytes]));
    }

    /** Those versions, in the order of `id`, with the columns the export writes. */
    static async exportRows<S extends Prisma.PageVersionSelect>(db: PrismaTx, ctx: Ctx, ids: readonly string[], select: S) {
        return db.pageVersion.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, select, orderBy: { id: 'asc' }, take: ids.length });
    }

    /**
     * Pages of the workspace whose automatic versions the compaction may thin:
     * more than one older than `olderThan`, or more than `cap` in all. A
     * keyset walk by page id, at most `take` a call.
     */
    static async compactionCandidates(
        db: PrismaTx,
        ctx: Ctx,
        input: { olderThan: Date; cap: number; afterPageId: string | null; take: number },
    ): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ pageId: string }>>(Prisma.sql`
            SELECT v."pageId" FROM "pm"."PageVersion" v
            WHERE v."tenantId" = ${ctx.tenantId} AND v."origin" = 'AUTOMATIC'
              ${input.afterPageId ? Prisma.sql`AND v."pageId" > ${input.afterPageId}` : Prisma.empty}
            GROUP BY v."pageId"
            HAVING COUNT(*) FILTER (WHERE v."createdAt" < ${input.olderThan}) > 1 OR COUNT(*) > ${input.cap}
            ORDER BY v."pageId"
            LIMIT ${input.take}`);
        return rows.map((r) => r.pageId);
    }

    /** A page's automatic versions (no content), newest first, bounded. */
    static async automaticOf(db: PrismaTx, ctx: Ctx, pageId: string): Promise<Array<{ id: string; number: number; createdAt: Date }>> {
        return db.pageVersion.findMany({
            where: { tenantId: ctx.tenantId, pageId, origin: 'AUTOMATIC' },
            orderBy: { number: 'desc' },
            take: PAGE_VERSIONS_COMPACT_READ,
            select: { id: true, number: true, createdAt: true },
        });
    }

    /** Delete these automatic versions of the page (never a saved or before-restore one). */
    static async deleteAutomatic(db: PrismaTx, ctx: Ctx, pageId: string, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        const r = await db.pageVersion.deleteMany({ where: { tenantId: ctx.tenantId, pageId, origin: 'AUTOMATIC', id: { in: [...ids] } } });
        return r.count;
    }
}

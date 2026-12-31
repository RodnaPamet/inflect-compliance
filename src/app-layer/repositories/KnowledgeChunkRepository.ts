/**
 * KnowledgeChunk rows — the only copy of chunk text (D-L4-2), written by the
 * index pipeline (vector store Phase 2, `docs/ai-architecture/weaviate.md`).
 *
 * Every method takes the caller's transaction (inside `runInTenantContext`, so
 * RLS applies and `text` passes the encryption extension) and the request
 * context, and filters on `ctx.tenantId` as well. No method takes a tenant id.
 *
 * The embeddings are not this module's business: they live behind
 * `VectorRepository`, and a chunk's embeddings leave with it by
 * `ON DELETE CASCADE` (the composite `(chunkId, tenantId)` foreign key).
 *
 * ── A changed chunk is REPLACED, never updated in place ────────────────
 *
 * When the text at a position changes, the old row is deleted and a new one
 * inserted. The cascade then takes every embedding model's vector of the old
 * text with it, so no vector of any model is ever left beside text it was not
 * computed from. Updating the row would keep the other models' vectors, with
 * a `contentHash` that no longer matches, until somebody re-embedded them.
 */
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { RequestContext } from '../types';

/** A chunk as the indexer wants it to be. */
export interface DesiredChunk {
    readonly chunkIndex: number;
    readonly text: string;
    readonly contentHash: string;
    /** Where in the source (document parsing Phase 2.2). Absent = a text chunk with no page or section. */
    readonly kind?: 'text' | 'table';
    readonly page?: number | null;
    readonly sectionPath?: string | null;
}

/** A stored chunk, text decrypted. */
export interface StoredChunk extends DesiredChunk {
    readonly id: string;
    readonly chunkerRevision: string;
}

/** Whose a source is, when it is a module's: stored on every chunk of it. */
export interface ChunkOwner {
    readonly module: GrantedModuleId;
    /** The module's own scope of the record now; null = in none. */
    readonly moduleScopeId: string | null;
}

/** Some of a module's sources of one name. */
export interface ModuleSources {
    readonly module: GrantedModuleId;
    readonly sourceModel: string;
    readonly sourceIds: readonly string[];
}

export interface ChunkReconcileOutcome {
    /** Positions whose text, hash and chunker were already as desired. */
    kept: number;
    /** Rows inserted: new positions, and positions whose text changed. */
    written: number;
    /** Rows deleted: positions the source no longer has, and replaced positions. */
    deleted: number;
}

/** The most chunks one hydration reads: the vector store's own `k` bound. */
export const MAX_HYDRATE_KEYS = 50;

export class KnowledgeChunkRepository {
    /**
     * Serialise every chunk write for ONE source, for the rest of the caller's
     * transaction. Two index runs of one source (an approval and a retry) then
     * re-cut it one after the other, each from the source as it reads under
     * the lock, so the later read is the one left standing. The key pair is
     * kept apart from the vector store's `knowledge-vector:` locks by its
     * first half.
     */
    static async lockSource(db: PrismaTx, ctx: RequestContext, sourceModel: string, sourceId: string): Promise<void> {
        await db.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`knowledge-chunk:${ctx.tenantId}`}), hashtext(${`${sourceModel}:${sourceId}`}))`,
        );
    }

    /** One source's chunks in position order, at most `take`. */
    static async listForSource(
        db: PrismaTx,
        ctx: RequestContext,
        sourceModel: string,
        sourceId: string,
        take: number,
    ): Promise<StoredChunk[]> {
        return db.knowledgeChunk.findMany({
            where: { tenantId: ctx.tenantId, sourceModel, sourceId },
            select: { id: true, chunkIndex: true, text: true, contentHash: true, chunkerRevision: true },
            orderBy: { chunkIndex: 'asc' },
            take,
        });
    }

    /**
     * Make one source's stored chunks exactly `desired`, cut by
     * `chunkerRevision`: keep a position whose hash and chunker match, replace
     * one whose do not, insert new positions, delete positions past the end.
     * `existing` is the caller's read of the source's rows in this transaction.
     *
     * `owner`: whose the source is, for a module's; every row written carries
     * it. A row that is KEPT keeps the scope it has, so the caller asks
     * `takeOutOfScope` for those as well.
     */
    static async reconcileSource(
        db: PrismaTx,
        ctx: RequestContext,
        sourceModel: string,
        sourceId: string,
        chunkerRevision: string,
        desired: readonly DesiredChunk[],
        existing: readonly StoredChunk[],
        owner: ChunkOwner | null = null,
    ): Promise<ChunkReconcileOutcome> {
        const want = new Map(desired.map((c) => [c.chunkIndex, c]));
        const stale: string[] = [];
        const keptIndexes = new Set<number>();
        for (const row of existing) {
            const d = want.get(row.chunkIndex);
            if (d && d.contentHash === row.contentHash && row.chunkerRevision === chunkerRevision) {
                keptIndexes.add(row.chunkIndex);
            } else {
                stale.push(row.id);
            }
        }
        if (stale.length > 0) {
            await db.knowledgeChunk.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: stale } } });
        }
        const fresh = desired.filter((c) => !keptIndexes.has(c.chunkIndex));
        if (fresh.length > 0) {
            await db.knowledgeChunk.createMany({
                data: fresh.map((c) => ({
                    tenantId: ctx.tenantId,
                    sourceModel,
                    sourceId,
                    chunkIndex: c.chunkIndex,
                    text: c.text,
                    contentHash: c.contentHash,
                    chunkerRevision,
                    kind: c.kind ?? 'text',
                    page: c.page ?? null,
                    sectionPath: c.sectionPath ?? null,
                    sourceModule: owner?.module ?? null,
                    moduleScopeId: owner?.moduleScopeId ?? null,
                })),
            });
        }
        return { kept: keptIndexes.size, written: fresh.length, deleted: stale.length };
    }

    /** How many chunks the tenant holds of `module`'s sources, or, for null, of every source of no module. */
    static async countForTenant(db: PrismaTx, ctx: RequestContext, module: GrantedModuleId | null): Promise<number> {
        return db.knowledgeChunk.count({ where: { tenantId: ctx.tenantId, sourceModule: module } });
    }

    /**
     * One page of the tenant's chunks of `module`'s sources (null = of every
     * source of no module), in id order after `afterId` — what the rebuild
     * reads, text decrypted.
     */
    static async listForTenant(
        db: PrismaTx,
        ctx: RequestContext,
        page: { module: GrantedModuleId | null; afterId?: string; take: number },
    ): Promise<Array<StoredChunk & { sourceModel: string; sourceId: string }>> {
        return db.knowledgeChunk.findMany({
            where: { tenantId: ctx.tenantId, sourceModule: page.module, ...(page.afterId ? { id: { gt: page.afterId } } : {}) },
            select: {
                id: true,
                sourceModel: true,
                sourceId: true,
                chunkIndex: true,
                text: true,
                contentHash: true,
                chunkerRevision: true,
            },
            orderBy: { id: 'asc' },
            take: page.take,
        });
    }

    /**
     * The chunks a search named, text decrypted — the query path's hydration
     * (vector store Phase 3.1). Exactly the given keys, in this tenant, at most
     * `MAX_HYDRATE_KEYS`; a key with no row (the chunk was re-cut or deleted
     * after the search read its vector) is simply absent from the answer.
     */
    static async findByKeys(
        db: PrismaTx,
        ctx: RequestContext,
        keys: ReadonlyArray<{ sourceModel: string; sourceId: string; chunkIndex: number }>,
    ): Promise<
        Array<{
            sourceModel: string;
            sourceId: string;
            chunkIndex: number;
            text: string;
            contentHash: string;
            kind: string;
            page: number | null;
            sectionPath: string | null;
        }>
    > {
        if (keys.length === 0) return [];
        if (keys.length > MAX_HYDRATE_KEYS) throw new RangeError(`at most ${MAX_HYDRATE_KEYS} chunks per hydration`);
        return db.knowledgeChunk.findMany({
            where: {
                tenantId: ctx.tenantId,
                OR: keys.map((k) => ({ sourceModel: k.sourceModel, sourceId: k.sourceId, chunkIndex: k.chunkIndex })),
            },
            select: {
                sourceModel: true,
                sourceId: true,
                chunkIndex: true,
                text: true,
                contentHash: true,
                kind: true,
                page: true,
                sectionPath: true,
            },
            take: keys.length,
        });
    }

    /** Delete one source's chunks (and, by cascade, every vector of them). */
    static async deleteForSource(
        db: PrismaTx,
        ctx: RequestContext,
        sourceModel: string,
        sourceId: string,
    ): Promise<number> {
        const { count } = await db.knowledgeChunk.deleteMany({
            where: { tenantId: ctx.tenantId, sourceModel, sourceId },
        });
        return count;
    }

    // ── A module's sources (Islestone module 6.5b1) ────────────────────────

    /** How many chunks of these sources stand in another scope than `moduleScopeId`, counted no further than `atMost`. */
    static async countOutOfScope(db: PrismaTx, ctx: RequestContext, of: ModuleSources, moduleScopeId: string | null, atMost: number): Promise<number> {
        if (of.sourceIds.length === 0) return 0;
        const rows = await db.$queryRaw<Array<{ n: number | bigint }>>(Prisma.sql`
            SELECT count(*)::int AS n FROM (SELECT 1 FROM "KnowledgeChunk" c WHERE ${ofSources(ctx, of)} AND ${outOfScope(moduleScopeId)} LIMIT ${atMost}) s`);
        return Number(rows[0]?.n ?? 0);
    }

    /**
     * Bring these sources' chunks to `moduleScopeId` and answer the ids of those that
     * stood in another. Each is locked `FOR UPDATE` first, in id order: a run
     * storing a vector reads the scope off the chunk under `FOR KEY SHARE`
     * (`vector/pgvector-store.ts`), so it either committed before this and its
     * vector is there to be changed, or waits and reads the new scope. The
     * UPDATE's own lock would not stop it.
     */
    static async takeOutOfScope(db: PrismaTx, ctx: RequestContext, of: ModuleSources, moduleScopeId: string | null): Promise<string[]> {
        if (of.sourceIds.length === 0) return [];
        const locked = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT c."id" FROM "KnowledgeChunk" c
             WHERE ${ofSources(ctx, of)} AND ${outOfScope(moduleScopeId)}
             ORDER BY c."id"
               FOR UPDATE`);
        const ids = locked.map((r) => r.id);
        if (ids.length > 0) {
            await db.$executeRaw(Prisma.sql`
                UPDATE "KnowledgeChunk" SET "moduleScopeId" = ${moduleScopeId}, "updatedAt" = now()
                 WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${ids}::text[])`);
        }
        return ids;
    }

    /** Delete the chunks of these sources, and by cascade every vector of them. Answers how many. */
    static async deleteForSources(db: PrismaTx, ctx: RequestContext, of: ModuleSources): Promise<number> {
        if (of.sourceIds.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`DELETE FROM "KnowledgeChunk" c WHERE ${ofSources(ctx, of)}`);
    }

    /**
     * The ids of the module's sources of one name that have a chunk, each once, in
     * id order after `after`, at most `take`: the module's own upkeep compares them
     * with its records.
     */
    static async listSourceIds(db: PrismaTx, ctx: RequestContext, of: Omit<ModuleSources, 'sourceIds'>, page: { after: string; take: number }): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ sourceId: string }>>(Prisma.sql`
            SELECT DISTINCT c."sourceId" FROM "KnowledgeChunk" c
             WHERE c."tenantId" = ${ctx.tenantId} AND c."sourceModel" = ${of.sourceModel} AND c."sourceId" > ${page.after}
               AND c."sourceModule" = ${of.module}::"GrantedModule"
             ORDER BY c."sourceId"
             LIMIT ${page.take}`);
        return rows.map((r) => r.sourceId);
    }

    /** Delete every chunk of the module in one scope, whatever its source. Answers how many. */
    static async deleteForScope(db: PrismaTx, ctx: RequestContext, module: GrantedModuleId, moduleScopeId: string): Promise<number> {
        const { count } = await db.knowledgeChunk.deleteMany({ where: { tenantId: ctx.tenantId, sourceModule: module, moduleScopeId } });
        return count;
    }
}

/** The chunks of these sources, as a condition on `c`. */
function ofSources(ctx: RequestContext, of: ModuleSources): Prisma.Sql {
    return Prisma.sql`c."tenantId" = ${ctx.tenantId} AND c."sourceModel" = ${of.sourceModel} AND c."sourceId" = ANY(${[...of.sourceIds]}::text[])
        AND c."sourceModule" = ${of.module}::"GrantedModule"`;
}

/** A chunk of `c` that stands in another scope than this one. */
function outOfScope(moduleScopeId: string | null): Prisma.Sql {
    return Prisma.sql`c."moduleScopeId" IS DISTINCT FROM ${moduleScopeId}::text`;
}

/**
 * Passage embeddings and retrieval for an external NIS2 assessment (#6288,
 * step 2a of epic #6286).
 *
 * The evaluation asks Claude about one NIS2 domain at a time, and a client's
 * upload is far larger than one call can read. So every readable passage is
 * embedded once, by the deployment's OWN embedding service (owner decision,
 * 2026-12-10), and the evaluation reads, for each question, the passages
 * closest to it.
 *
 *   embedAssessmentPassages  writes a vector on every passage in scope that
 *                            has none of the configured model. Called by the
 *                            extraction job for the file it just read, and by
 *                            the evaluation for the whole assessment, so a
 *                            pass that failed is caught up before it matters.
 *   nearestPassages          the closest passages to each query vector, in
 *                            ONE statement, among the READY files of one
 *                            assessment.
 *
 * ── Where the text goes ────────────────────────────────────────────────
 *
 * Only to the tenant's embedding route (`getEmbeddingProvider`), which is
 * inside the deployment for every residency: there is no external embedding
 * route (`lib/ai/embeddings/select.ts`). A refused route is a named outcome,
 * never a stub vector: a stub vector stored on a passage is a passage no
 * real query can find, and nothing about the row would say so.
 *
 * ── Shape ──────────────────────────────────────────────────────────────
 *
 * The vector sits on the passage's own row (`embedding`, `embeddingModel`),
 * written and read by tagged `Prisma.sql` only, inside
 * `runInTenantContext`, with `"tenantId"` named in every statement as well
 * as RLS. A passage is written once and never edited, so a vector can only
 * be stale by MODEL, and the configured model is part of every filter.
 *
 * @module app-layer/services/nis2-external-passages
 */
import { Prisma } from '@prisma/client';
import { runInTenantContext } from '@/lib/db-context';
import { getEmbeddingProvider, type EmbeddingRouteRefusal } from '@/lib/ai/embeddings/select';
import { INDEX_EMBED_BATCH, type EmbeddingFailure, type EmbeddingProvider } from '@/lib/ai/embeddings/types';
import { recordNis2ExternalEmbed } from '@/lib/observability/integration-metrics';
import type { RequestContext } from '@/app-layer/types';

/** Passages read per page while embedding; each page is embedded before the next is read. */
export const EMBED_READ_PAGE = 200;

/** At most this many query vectors in one `nearestPassages` call. */
export const MAX_QUERIES_PER_SEARCH = 64;

/** At most this many passages per query. */
export const MAX_PASSAGES_PER_QUERY = 50;

export type PassageEmbedResult =
    | { readonly ok: true; readonly embedded: number; readonly calls: number; readonly model: string }
    | {
          readonly ok: false;
          readonly reason: 'ROUTE_REFUSED';
          readonly refusal: EmbeddingRouteRefusal;
          readonly embedded: number;
          readonly calls: number;
      }
    | {
          readonly ok: false;
          readonly reason: 'EMBED_FAILED';
          readonly failure: EmbeddingFailure;
          readonly embedded: number;
          readonly calls: number;
      };

export interface PassageScope {
    readonly assessmentId?: string;
    readonly fileId?: string;
}

export interface PassageEmbedDeps {
    /** A provider to use instead of the tenant's route. Tests only. */
    readonly provider?: EmbeddingProvider;
}

/** The tenant's AI residency, which decides the embedding route. */
async function readResidency(ctx: RequestContext): Promise<'EXTERNAL' | 'LOCAL_ONLY' | null> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { aiResidency: true } }),
    );
    return settings?.aiResidency ?? null;
}

/** The embedding provider for this tenant, or the route's refusal. */
export async function passageEmbeddingProvider(
    ctx: RequestContext,
    deps: PassageEmbedDeps = {},
): Promise<{ ok: true; provider: EmbeddingProvider } | { ok: false; refusal: EmbeddingRouteRefusal }> {
    if (deps.provider) return { ok: true, provider: deps.provider };
    const choice = getEmbeddingProvider({ residency: await readResidency(ctx) });
    return choice.ok ? { ok: true, provider: choice.provider } : { ok: false, refusal: choice.reason };
}

function vectorLiteral(vector: readonly number[]): string {
    return `[${vector.join(',')}]`;
}

function scopeWhere(ctx: RequestContext, scope: PassageScope) {
    return {
        tenantId: ctx.tenantId,
        ...(scope.fileId ? { fileId: scope.fileId } : {}),
        file: {
            tenantId: ctx.tenantId,
            status: 'READY',
            ...(scope.assessmentId ? { assessmentId: scope.assessmentId } : {}),
        },
    };
}

/**
 * Embed every passage in scope that has no vector of the configured model.
 * Never throws for a reason it can name: a refused route or a failed call is
 * the result, and what was written before it stays written.
 */
export async function embedAssessmentPassages(
    ctx: RequestContext,
    scope: PassageScope,
    deps: PassageEmbedDeps = {},
): Promise<PassageEmbedResult> {
    const result = await embed(ctx, scope, deps);
    recordNis2ExternalEmbed({
        outcome: result.ok ? 'EMBEDDED' : result.reason,
        reason: result.ok ? undefined : result.reason === 'ROUTE_REFUSED' ? result.refusal : result.failure,
        passages: result.embedded,
    });
    return result;
}

async function embed(ctx: RequestContext, scope: PassageScope, deps: PassageEmbedDeps): Promise<PassageEmbedResult> {
    if (!scope.assessmentId && !scope.fileId) throw new Error('embedAssessmentPassages needs an assessment or a file');
    const chosen = await passageEmbeddingProvider(ctx, deps);
    if (!chosen.ok) return { ok: false, reason: 'ROUTE_REFUSED', refusal: chosen.refusal, embedded: 0, calls: 0 };
    const provider = chosen.provider;
    const model = provider.model;

    let embedded = 0;
    let calls = 0;
    // A cursor on id, so every page is new rows: a passage whose write was
    // lost (removed meanwhile) is never read again in this pass.
    let after = '';
    // A paged read: each page is embedded and written before the next is read.
    for (;;) { // guardrail-allow: n+1
        const page = await runInTenantContext(ctx, (db) =>
            db.nis2ExternalAssessmentChunk.findMany({
                where: {
                    ...scopeWhere(ctx, scope),
                    id: { gt: after },
                    OR: [{ embeddingModel: null }, { embeddingModel: { not: model } }],
                },
                select: { id: true, text: true },
                orderBy: { id: 'asc' },
                take: EMBED_READ_PAGE,
            }),
        );
        if (page.length === 0) break;
        after = page[page.length - 1].id;

        for (let start = 0; start < page.length; start += INDEX_EMBED_BATCH) {
            const batch = page.slice(start, start + INDEX_EMBED_BATCH);
            calls += 1;
            const answer = await provider.embed(
                batch.map((c) => c.text),
                { inputType: 'passage' },
            );
            if (!answer.ok) return { ok: false, reason: 'EMBED_FAILED', failure: answer.reason, embedded, calls };
            // The provider checks what it served; these are the two facts the
            // row is keyed on, so a drifted provider is refused, not filed
            // under the wrong model.
            if (answer.model !== model) {
                return { ok: false, reason: 'EMBED_FAILED', failure: 'SERVED_MODEL_MISMATCH', embedded, calls };
            }
            if (answer.vectors.length !== batch.length) {
                return { ok: false, reason: 'EMBED_FAILED', failure: 'COUNT_MISMATCH', embedded, calls };
            }
            const values = batch.map((c, i) => Prisma.sql`(${c.id}, ${vectorLiteral(answer.vectors[i])})`);
            const written = await runInTenantContext(ctx, (db) =>
                db.$executeRaw(Prisma.sql`
                    UPDATE "Nis2ExternalAssessmentChunk" AS t
                    SET "embedding" = v.vec::vector, "embeddingModel" = ${model}
                    FROM (VALUES ${Prisma.join(values)}) AS v(id, vec)
                    WHERE t."id" = v.id AND t."tenantId" = ${ctx.tenantId}`),
            );
            embedded += written;
        }
        if (page.length < EMBED_READ_PAGE) break;
    }
    return { ok: true, embedded, calls, model };
}

/** How many READY passages of the assessment have no vector of `model`. */
export async function countUnembeddedPassages(
    ctx: RequestContext,
    assessmentId: string,
    model: string,
): Promise<number> {
    return runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessmentChunk.count({
            where: {
                ...scopeWhere(ctx, { assessmentId }),
                OR: [{ embeddingModel: null }, { embeddingModel: { not: model } }],
            },
        }),
    );
}

export interface PassageHit {
    /** Index into the `queries` the call was given. */
    readonly queryIndex: number;
    readonly chunkId: string;
    /** Cosine distance, 0 (same direction) to 2. */
    readonly distance: number;
}

/**
 * The `k` passages closest to each query vector, among the READY files of one
 * assessment, embedded by `model`. One statement for every query. Ordered by
 * query, then distance, then id, so a tie is decided the same way every time.
 */
export async function nearestPassages(
    ctx: RequestContext,
    assessmentId: string,
    model: string,
    queries: readonly (readonly number[])[],
    k: number,
): Promise<PassageHit[]> {
    if (queries.length === 0) return [];
    if (queries.length > MAX_QUERIES_PER_SEARCH) {
        throw new Error(`nearestPassages takes at most ${MAX_QUERIES_PER_SEARCH} queries`);
    }
    if (!Number.isInteger(k) || k < 1 || k > MAX_PASSAGES_PER_QUERY) {
        throw new Error(`nearestPassages takes k from 1 to ${MAX_PASSAGES_PER_QUERY}`);
    }
    const literals = queries.map(vectorLiteral);
    const rows = await runInTenantContext(ctx, (db) =>
        db.$queryRaw<Array<{ queryIndex: number | bigint; chunkId: string; distance: number }>>(Prisma.sql`
            SELECT (q.idx - 1)::int AS "queryIndex", h."id" AS "chunkId", h.distance::float8 AS distance
            FROM unnest(${literals}::text[]) WITH ORDINALITY AS q(vec, idx)
            CROSS JOIN LATERAL (
                SELECT c."id", (c."embedding" <=> q.vec::vector) AS distance
                FROM "Nis2ExternalAssessmentChunk" c
                JOIN "Nis2ExternalAssessmentFile" f
                  ON f."id" = c."fileId" AND f."tenantId" = c."tenantId"
                WHERE c."tenantId" = ${ctx.tenantId}
                  AND f."tenantId" = ${ctx.tenantId}
                  AND f."assessmentId" = ${assessmentId}
                  AND f."status" = 'READY'
                  AND c."embeddingModel" = ${model}
                ORDER BY 2, c."id"
                LIMIT ${k}
            ) h
            ORDER BY 1, 3, 2`),
    );
    return rows.map((r) => ({ queryIndex: Number(r.queryIndex), chunkId: r.chunkId, distance: Number(r.distance) }));
}

/**
 * Agent memory's embedding (agent memory, Step 3; `docs/agent-memory-design.md`).
 *
 * The one place a memory's text becomes a vector: `passage` when the agent
 * remembers (`writeExtractedMemories`), `query` when it recalls (Step 5). Both
 * go through the deployment's embedding seam (`src/lib/ai/embeddings/`), routed
 * by the tenant's residency, so memory text reaches the in-deployment service
 * and nowhere else. There is no external embedding route.
 *
 * Three rules:
 *
 *   - **All or nothing.** A call returns a vector for every text, or one named
 *     refusal. A partial batch is never returned, so a write stores nothing it
 *     could not embed and a recall never ranks against half an answer.
 *   - **The answer is checked, not trusted.** The model and dimension the
 *     service reports must be the provider's, every vector must be the right
 *     length, finite and not all zero. Anything else is `UNUSABLE_VECTOR`.
 *   - **The revision comes from the answer.** It is the reported model and the
 *     vector length (`memoryEmbeddingRevision`); no caller names it.
 *
 * Texts never reach a log line or a metric: a refusal logs its reason, the
 * input type and the count.
 *
 * @module app-layer/services/agent-memory-embedding
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability';
import { recordAgentMemoryEmbed } from '@/lib/observability/integration-metrics';
import {
    getEmbeddingProvider,
    type EmbeddingProviderChoice,
    type EmbeddingRouteRefusal,
    type EmbeddingSelection,
} from '@/lib/ai/embeddings/select';
import { INDEX_EMBED_BATCH, type EmbeddingFailure, type EmbeddingInputType } from '@/lib/ai/embeddings/types';
import { memoryEmbeddingRevision } from '@/lib/agentic/memory/embedding-revision';

/** The factory a call uses: the deployment's, unless a test hands its own. */
export type MemoryEmbedder = (sel: EmbeddingSelection) => EmbeddingProviderChoice;

export interface MemoryEmbeddingDeps {
    /** `undefined` = the deployment's residency-routed factory. Tests only. */
    readonly embedder?: MemoryEmbedder;
}

export type MemoryEmbeddingRefusal =
    /** No embedding route for this tenant; `route` names why. Nothing was sent. */
    | { readonly ok: false; readonly reason: 'ROUTE_REFUSED'; readonly route: EmbeddingRouteRefusal }
    /** The service refused or failed; `failure` is the seam's reason. */
    | { readonly ok: false; readonly reason: 'EMBED_FAILED'; readonly failure: EmbeddingFailure }
    /** An answer that was not a usable vector for every text, of the provider's model and dimension. */
    | { readonly ok: false; readonly reason: 'UNUSABLE_VECTOR' }
    /** The provider's model and dimension cannot be stored as a revision. Nothing was sent. */
    | { readonly ok: false; readonly reason: 'REVISION_UNREPRESENTABLE' };

export type MemoryEmbeddingResult =
    | {
          readonly ok: true;
          /** One vector per input text, in input order. */
          readonly vectors: readonly (readonly number[])[];
          /** `<model>@<dims>`, stored on every row these vectors are written to. */
          readonly revision: string;
          readonly dims: number;
      }
    | MemoryEmbeddingRefusal;

/** The tenant's AI residency, which decides the embedding route. */
async function readResidency(ctx: RequestContext): Promise<EmbeddingSelection> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { aiResidency: true } }),
    );
    return { residency: settings?.aiResidency ?? null };
}

function usable(vector: readonly number[], dims: number): boolean {
    return (
        vector.length === dims &&
        vector.every((x) => typeof x === 'number' && Number.isFinite(x)) &&
        vector.some((x) => x !== 0)
    );
}

/** Records the metric and, for a refusal, logs its reason and the count: never a text. */
function settle(
    call: { readonly inputType: EmbeddingInputType; readonly texts: readonly string[] },
    result: MemoryEmbeddingResult,
): MemoryEmbeddingResult {
    if (result.ok) {
        recordAgentMemoryEmbed({ inputType: call.inputType, outcome: 'ok' });
        return result;
    }
    const detail =
        result.reason === 'ROUTE_REFUSED' ? result.route : result.reason === 'EMBED_FAILED' ? result.failure : undefined;
    recordAgentMemoryEmbed({ inputType: call.inputType, outcome: result.reason, reason: detail });
    logger.warn('agent_memory.embed_refused', {
        inputType: call.inputType,
        count: call.texts.length,
        outcome: result.reason,
        reason: result.reason === 'ROUTE_REFUSED' ? result.route : result.reason === 'EMBED_FAILED' ? result.failure : 'none',
    });
    return result;
}

async function embedMemoryTexts(
    ctx: RequestContext,
    texts: readonly string[],
    inputType: EmbeddingInputType,
    deps: MemoryEmbeddingDeps,
): Promise<MemoryEmbeddingResult> {
    if (texts.length === 0) throw new Error('embedMemoryTexts: no texts');
    const call = { inputType, texts };
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    if (!choice.ok) return settle(call, { ok: false, reason: 'ROUTE_REFUSED', route: choice.reason });
    const provider = choice.provider;
    const revision = memoryEmbeddingRevision(provider.model, provider.dimensions);
    if (revision === null) return settle(call, { ok: false, reason: 'REVISION_UNREPRESENTABLE' });

    const vectors: (readonly number[])[] = [];
    for (let start = 0; start < texts.length; start += INDEX_EMBED_BATCH) {
        const batch = texts.slice(start, start + INDEX_EMBED_BATCH);
        const result = await provider.embed(batch, { inputType });
        if (!result.ok) {
            return settle(call, { ok: false, reason: 'EMBED_FAILED', failure: result.reason });
        }
        if (
            result.model !== provider.model ||
            result.dimensions !== provider.dimensions ||
            result.vectors.length !== batch.length ||
            !result.vectors.every((v) => usable(v, provider.dimensions))
        ) {
            return settle(call, { ok: false, reason: 'UNUSABLE_VECTOR' });
        }
        vectors.push(...result.vectors);
    }
    return settle(call, { ok: true, vectors, revision, dims: provider.dimensions });
}

/** Embed memory texts as passages, for storing. */
export function embedMemoryPassages(
    ctx: RequestContext,
    texts: readonly string[],
    deps: MemoryEmbeddingDeps = {},
): Promise<MemoryEmbeddingResult> {
    return embedMemoryTexts(ctx, texts, 'passage', deps);
}

/** Embed several texts as queries: remember's facts, to find the memories they resemble (Step 6). */
export function embedMemoryQueries(
    ctx: RequestContext,
    texts: readonly string[],
    deps: MemoryEmbeddingDeps = {},
): Promise<MemoryEmbeddingResult> {
    return embedMemoryTexts(ctx, texts, 'query', deps);
}

/** Embed a recall query (Step 5). */
export function embedMemoryQuery(
    ctx: RequestContext,
    text: string,
    deps: MemoryEmbeddingDeps = {},
): Promise<MemoryEmbeddingResult> {
    return embedMemoryTexts(ctx, [text], 'query', deps);
}

/**
 * The revision a memory would be stored under now, or null when no route can
 * embed one: a starting fact's preview asks before a person confirms. No text
 * is sent.
 */
export async function memoryEmbeddingRevisionNow(ctx: RequestContext, deps: MemoryEmbeddingDeps = {}): Promise<string | null> {
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    return choice.ok ? memoryEmbeddingRevision(choice.provider.model, choice.provider.dimensions) : null;
}

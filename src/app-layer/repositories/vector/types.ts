/**
 * The vector store's record shapes and its backend contract.
 *
 * Nothing outside `src/app-layer/repositories/VectorRepository.ts` and this
 * directory may import from here (ESLint `local/vector-store-single-seam`).
 * Callers go through the repository, which validates every record and every
 * query before a backend sees it.
 *
 * ── The vectors-only rule (D-L4-2) ────────────────────────────────────
 *
 * A row in the vector store is a KEY and a VECTOR, never text. The key is
 * `(tenantId, sourceModel, sourceId, chunkIndex, embeddingRevision)`; beside
 * it sit the `contentHash` of the chunk the vector was computed from and the
 * vector's `dimensions`. The chunk's text lives in Postgres under the
 * encryption manifest (`KnowledgeChunk.text`; the pgvector backend's row
 * references its chunk and never carries text) and is hydrated at query time through the ordinary
 * repositories, under RLS. So every field here is derived from a source row
 * plus an embedding call: losing the store loses nothing, and
 * `rebuildRevision` restores it from the system of record.
 *
 * `VectorRecord` has no text member, and the repository REFUSES a record
 * carrying any key it does not name, so a caller that spreads a chunk object
 * (`{ ...chunk, embedding }`) into a write is refused rather than having its
 * text silently dropped or, in a later backend, silently stored.
 */

import type { RequestContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** The identity of one chunk's vector inside a tenant, minus the tenant. */
export interface VectorKey {
    /** The Prisma model the chunk was cut from, e.g. `PolicyVersion`. */
    sourceModel: string;
    /** That row's id. */
    sourceId: string;
    /** The chunk's position within its source, from 0. */
    chunkIndex: number;
    /**
     * Which embedding produced the vector: model and anything else that
     * changes the vector space (dimensions, normalisation, prompt prefix).
     * Vectors of two revisions are never compared with each other.
     */
    embeddingRevision: string;
}

/** One vector, ready to store. Deliberately carries no text. */
export interface VectorRecord extends VectorKey {
    /** Hex SHA-256 of the chunk text the vector was computed from. */
    contentHash: string;
    /** The vector itself; its length is `dimensions`. */
    embedding: readonly number[];
}

/** What a stored row looks like when listed: the key and the hash, no vector. */
export interface StoredVectorKey extends VectorKey {
    contentHash: string;
    dimensions: number;
}

/**
 * How a search reaches its rows (vector store Phase 3.2).
 *
 *   auto   the store decides. A module's rows (`moduleRows`): always an EXACT
 *          scan. Of the others: an EXACT scan while the tenant holds at most
 *          `EXACT_SCAN_MAX_ROWS` vectors of the revision, the shared ANN index
 *          above that, and an exact scan again when the index returned fewer
 *          than `k` rows of a tenant that holds more. What every caller uses.
 *   index  the ANN index only, never the fallback — the floor probe's ANN arm
 *          (Phase 3.6 measures it against `exact`), and the tests that prove
 *          the iterative scan keeps a small tenant's recall.
 *   exact  a sequential scan of the tenant's rows: the probe's ground truth.
 */
export const VECTOR_SEARCH_STRATEGIES = ['auto', 'index', 'exact'] as const;
export type VectorSearchStrategy = (typeof VECTOR_SEARCH_STRATEGIES)[number];

/**
 * The rows of a granted module a caller may see (Islestone module 6.5a). A row
 * takes its module and scope from its chunk (`KnowledgeChunk.sourceModule`,
 * `moduleScopeId`); what a scope is, only the module knows.
 *
 * It narrows what is read, counted and compared; it admits nothing by itself.
 * The row policy `module_visibility` still decides whether this request holds
 * the module, and the module still reads each hit's source again.
 */
export interface VectorModuleRows {
    readonly module: GrantedModuleId;
    /** The scopes the caller may see now. A row of any other is not read. */
    readonly scopes: readonly string[];
    /** Also the module's rows that stand in no scope. */
    readonly unscoped: boolean;
}

export interface VectorSearchQuery {
    embeddingRevision: string;
    embedding: readonly number[];
    /** At most `MAX_SEARCH_K`. */
    k: number;
    /** Restrict the search to these source models; absent = every model. */
    sourceModels?: readonly string[];
    /**
     * Whose rows. Absent = the rows of NO module, which is what GRC's search
     * asks for: a caller that forgets this misses a module's rows and never
     * reads them. No scope and `unscoped: false` admits nothing.
     */
    moduleRows?: VectorModuleRows;
    /** Absent = `auto`. */
    strategy?: VectorSearchStrategy;
    /**
     * The longest any one statement of this search may run in the database,
     * which then stops it and the search is refused `SEARCH_TIMEOUT` (Islestone
     * module 6.5c). Absent = the connection's own limit. The transaction's own
     * timeout frees the caller and leaves the statement running.
     */
    statementTimeoutMs?: number;
}

/** A search hit: a reference to hydrate under RLS, and a cosine similarity. */
export interface VectorMatch {
    sourceModel: string;
    sourceId: string;
    chunkIndex: number;
    contentHash: string;
    /** Cosine similarity in [-1, 1]; higher is closer. */
    score: number;
}

export interface UpsertOutcome {
    inserted: number;
    /** The chunk's content hash moved, so its vector was replaced. */
    updated: number;
    /** Same key, same content hash: nothing written. */
    unchanged: number;
}

export interface RebuildOutcome extends UpsertOutcome {
    /** Rows of the revision that the source no longer produces. */
    deleted: number;
}

/**
 * A backend. Every method takes the request context and derives the tenant
 * from `ctx.tenantId` alone: there is no method that takes a tenant id as a
 * plain argument, so no caller can name another tenant's rows.
 *
 * Backends receive input the repository has already validated.
 */
export interface VectorStoreBackend {
    readonly kind: 'in-process' | 'pgvector';
    upsert(ctx: RequestContext, records: readonly VectorRecord[]): Promise<UpsertOutcome>;
    search(ctx: RequestContext, query: VectorSearchQuery): Promise<VectorMatch[]>;
    /** Keys of the tenant's rows for one revision, ordered, at most `limit`. */
    listKeys(
        ctx: RequestContext,
        embeddingRevision: string,
        limit: number,
    ): Promise<StoredVectorKey[]>;
    /** Keys of ONE source's rows for one revision, in chunk order, at most `limit`. */
    listSourceKeys(
        ctx: RequestContext,
        embeddingRevision: string,
        sourceModel: string,
        sourceId: string,
        limit: number,
    ): Promise<StoredVectorKey[]>;
    deleteSource(ctx: RequestContext, sourceModel: string, sourceId: string): Promise<number>;
    /** Every vector of the tenant the context may see: a module's only while it holds the module. */
    deleteTenant(ctx: RequestContext): Promise<number>;
    /**
     * Make the tenant's rows for `embeddingRevision`, those of `module` (null =
     * of no module), exactly the records the batches yield. Rows the batches do
     * not yield are deleted only after the LAST batch was written: a source that
     * throws part-way leaves a superset and deletes nothing. Another module's
     * rows are not the batches' to judge and are never deleted.
     */
    rebuildRevision(
        ctx: RequestContext,
        embeddingRevision: string,
        batches: AsyncIterable<readonly VectorRecord[]>,
        module: GrantedModuleId | null,
    ): Promise<RebuildOutcome & { seen: number }>;
}

/** Refusal reasons, each named so a caller and a log line can tell them apart. */
export type VectorStoreRefusal =
    | 'VECTOR_STORE_DISABLED'
    | 'PGVECTOR_NOT_INSTALLED'
    /** pgvector only: a record names a chunk that does not exist in the tenant. */
    | 'CHUNK_NOT_FOUND'
    /**
     * pgvector only: a record's `contentHash` is not its chunk's. The chunk's
     * text changed after the vector was computed (a newer index run replaced
     * it), so storing the vector would hang one text's vector on another.
     */
    | 'CONTENT_HASH_MISMATCH'
    | 'INVALID_RECORD'
    | 'UNKNOWN_RECORD_FIELD'
    | 'DIMENSION_MISMATCH'
    | 'REVISION_DIMENSION_MISMATCH'
    | 'DUPLICATE_KEY_IN_BATCH'
    | 'BATCH_TOO_LARGE'
    | 'INVALID_QUERY'
    /** pgvector only: a statement passed the query's `statementTimeoutMs`. */
    | 'SEARCH_TIMEOUT'
    | 'MIXED_REVISIONS'
    | 'EMPTY_REBUILD_SOURCE';

export class VectorStoreError extends Error {
    constructor(
        readonly reason: VectorStoreRefusal,
        message: string,
    ) {
        super(`${reason}: ${message}`);
        this.name = 'VectorStoreError';
    }
}

/** Bounds, in one place. */
export const MAX_SEARCH_K = 50;
/** The most scopes one search may name: more projects than a workspace is expected to hold. */
export const MAX_SEARCH_SCOPES = 5_000;

// The search and build parameters live in a leaf module outside this
// directory, so the retriever revision (and the mount gate that keys on it) can
// read them without loading a backend.
export { EXACT_SCAN_MAX_ROWS, HNSW_BUILD, HNSW_SEARCH } from '../vector-search-params';

/**
 * How many vectors one call may write. They go in one transaction, which has five
 * seconds (`TENANT_TX_TIMEOUT_MS`), and each is placed in every graph over its
 * model, a few milliseconds a graph. 500 took over half of that on an idle machine
 * and all of it on a busy one. The indexer writes 8 at a time.
 */
export const MAX_UPSERT_BATCH = 100;
export const MAX_LIST_KEYS = 5000;
export const MAX_DIMENSIONS = 4096;
export const MAX_CHUNK_INDEX = 100_000;

/** True when a search of these rows can return nothing, whatever is stored. */
export function admitsNoRow(rows: VectorModuleRows | undefined): boolean {
    return rows !== undefined && rows.scopes.length === 0 && !rows.unscoped;
}

/** The map key of one row inside a tenant. */
export function keyOf(k: VectorKey): string {
    return `${k.embeddingRevision}\u0000${k.sourceModel}\u0000${k.sourceId}\u0000${k.chunkIndex}`;
}

/** Deterministic order: model, id, chunk. Used by every backend's listing. */
export function compareKeys(
    a: Pick<VectorKey, 'sourceModel' | 'sourceId' | 'chunkIndex'>,
    b: Pick<VectorKey, 'sourceModel' | 'sourceId' | 'chunkIndex'>,
): number {
    if (a.sourceModel !== b.sourceModel) return a.sourceModel < b.sourceModel ? -1 : 1;
    if (a.sourceId !== b.sourceId) return a.sourceId < b.sourceId ? -1 : 1;
    return a.chunkIndex - b.chunkIndex;
}

/** Cosine similarity of two equal-length, non-zero vectors. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

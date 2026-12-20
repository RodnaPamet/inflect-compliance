/**
 * An agent memory's embedding revision (agent memory, Step 3;
 * `docs/agent-memory-design.md`).
 *
 * Every stored memory names the revision that produced its vector, and recall
 * scores only the rows of the query's own revision
 * (`src/lib/agentic/memory/similarity.ts`). The revision is `<model>@<dims>`:
 * the MODEL the embedding service reported serving and the vector's length.
 * Never the provider id or a URL, by the rule in
 * `src/lib/ai/embeddings/revision.ts`: a vector made on the CPU arm and one made
 * on the GPU arm of the same model are one revision.
 *
 * Pure and client-safe.
 */

/** The shape a stored revision must have (the write refuses any other). */
export const MEMORY_EMBEDDING_REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/;

/** The largest vector a revision may name: the embedding seam's own bound. */
export const MEMORY_EMBEDDING_MAX_DIMS = 8192;

/**
 * The revision for a model and a vector length, or `null` when the pair cannot
 * be stored as one: an empty or padded model id, a character the stored shape
 * refuses, a length out of range, or a result longer than the shape allows.
 */
export function memoryEmbeddingRevision(model: string, dims: number): string | null {
    if (model.length === 0 || model !== model.trim()) return null;
    if (!Number.isInteger(dims) || dims < 1 || dims > MEMORY_EMBEDDING_MAX_DIMS) return null;
    const revision = `${model}@${dims}`;
    return MEMORY_EMBEDDING_REVISION_PATTERN.test(revision) ? revision : null;
}

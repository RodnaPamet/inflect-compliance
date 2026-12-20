/**
 * Recall's ranking, in process (agent memory, `docs/agent-memory-design.md`).
 *
 * A memory set is one agent's live rows, at most `AGENT_MEMORY_MAX_LIVE`, so
 * recall decrypts them and ranks them here by cosine similarity rather than
 * through an ANN index. The vector is encrypted at rest with the text; nothing
 * here sees text.
 *
 * Two rules that keep two vector spaces from being mixed, each a refusal rather
 * than a coercion:
 *
 *   - a stored vector of another embedding REVISION is skipped, never scored;
 *   - a stored vector of the right revision but the wrong LENGTH, or one that
 *     does not decode to finite numbers, is skipped and counted, never scored.
 *
 * Pure: no database, no clock, no network.
 */

/** One stored candidate, as recall reads it. */
export interface MemoryVectorCandidate {
    readonly id: string;
    readonly embeddingRevision: string;
    readonly embeddingDims: number;
    /** The decrypted `memoryEmbedding`: a JSON array of numbers. */
    readonly memoryEmbedding: string;
}

export interface RankedMemory {
    readonly id: string;
    readonly score: number;
}

export interface RankOutcome {
    readonly ranked: readonly RankedMemory[];
    /** Candidates of another revision: a model change, not an error. */
    readonly otherRevision: number;
    /** Candidates that would not decode or had the wrong length: an error worth counting. */
    readonly unreadable: number;
}

/** Encode a vector for `memoryEmbedding`. Refuses an empty, non-finite or zero vector. */
export function encodeMemoryEmbedding(vector: readonly number[]): string {
    if (!isUsableVector(vector)) {
        throw new Error('encodeMemoryEmbedding: a vector must be non-empty, finite and not all zero');
    }
    return JSON.stringify(vector);
}

/** Decode a stored `memoryEmbedding`, or null when it is not a usable vector of `dims` numbers. */
export function decodeMemoryEmbedding(stored: string, dims: number): number[] | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stored);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== dims) return null;
    if (!parsed.every((x): x is number => typeof x === 'number')) return null;
    return isUsableVector(parsed) ? parsed : null;
}

/** Cosine similarity of two vectors of equal length. Refuses a length mismatch. */
export function cosine(a: readonly number[], b: readonly number[]): number {
    if (a.length !== b.length || a.length === 0) {
        throw new Error('cosine: vectors must be non-empty and of equal length');
    }
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if (na === 0 || nb === 0) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Rank candidates against a query vector of `revision`, best first, at most `k`.
 * Ties are broken by id so the order is stable.
 */
export function rankMemories(
    query: readonly number[],
    revision: string,
    candidates: readonly MemoryVectorCandidate[],
    k: number,
): RankOutcome {
    if (!isUsableVector(query)) throw new Error('rankMemories: the query vector is not usable');
    if (!Number.isInteger(k) || k < 1) throw new Error('rankMemories: k must be a positive integer');
    let otherRevision = 0;
    let unreadable = 0;
    const scored: RankedMemory[] = [];
    for (const c of candidates) {
        if (c.embeddingRevision !== revision) {
            otherRevision++;
            continue;
        }
        if (c.embeddingDims !== query.length) {
            unreadable++;
            continue;
        }
        const vector = decodeMemoryEmbedding(c.memoryEmbedding, c.embeddingDims);
        if (vector === null) {
            unreadable++;
            continue;
        }
        scored.push({ id: c.id, score: cosine(query, vector) });
    }
    scored.sort((x, y) => (y.score !== x.score ? y.score - x.score : x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return { ranked: scored.slice(0, k), otherRevision, unreadable };
}

function isUsableVector(v: readonly unknown[]): v is number[] {
    return (
        v.length > 0 &&
        v.every((x) => typeof x === 'number' && Number.isFinite(x)) &&
        (v as number[]).some((x) => x !== 0)
    );
}

/**
 * How one run of the `knowledge-index` job ended (vector store Phase 2.1,
 * `docs/ai-architecture/weaviate.md`). Every run ends in exactly one of
 * these, and each is a label on `knowledge_index.runs`, so "indexed",
 * "nothing to do", "switched off" and "broken" are four different series
 * rather than one success count.
 *
 * @module lib/knowledge/index-outcome
 */

/** The run did its work. A success. */
export const KNOWLEDGE_INDEX_OK_OUTCOMES = [
    /** Chunks were written or removed, or vectors were stored. */
    'INDEXED',
    /** The source's chunks and vectors were already exactly right: a no-op. */
    'UNCHANGED',
    /**
     * The source yields no text now (gone, not approved, an external link, no
     * words), and whatever chunks it had were removed.
     */
    'SOURCE_NOT_INDEXABLE',
    /**
     * A newer run re-cut the source while this one was embedding; its vectors
     * were refused (`CONTENT_HASH_MISMATCH`) rather than filed against the
     * newer text, and the newer run owns the write.
     */
    'SUPERSEDED',
] as const;

/** The run did NOT do its work. A failure, named. */
export const KNOWLEDGE_INDEX_FAILED_OUTCOMES = [
    /** `VECTOR_STORE_BACKEND` is not `pgvector`. Nothing was read or written. */
    'VECTOR_STORE_DISABLED',
    /** No embedding route for the tenant (`AI_EMBED_LOCAL_*`). Nothing was read or written. */
    'EMBEDDING_NOT_CONFIGURED',
    /** The payload names a model the index has no reader for. */
    'UNKNOWN_SOURCE_MODEL',
    /**
     * The source cuts into more chunks than one source may hold. Nothing new
     * was written, and its older chunks were removed.
     */
    'SOURCE_TOO_LARGE',
    /** An embedding call failed; the chunks are stored and the next run embeds them. */
    'EMBED_FAILED',
    /** The vector store refused (not installed, a dimension clash). */
    'STORE_REFUSED',
    /**
     * A file the parser refused (or that it could not reach), which is not text
     * the plain chunker could read instead (document parsing Phase 2.1). The
     * file's existing chunks, of the same bytes, are kept; an outage is retried.
     */
    'PARSE_FAILED',
    /** The guard held a file's parsed text for review (G4). Its chunks were removed. */
    'PARSE_WITHHELD',
    /** A file's stored bytes could not be read, were over the cap, or did not hash to the row. */
    'SOURCE_UNREADABLE',
] as const;

export type KnowledgeIndexOkOutcome = (typeof KNOWLEDGE_INDEX_OK_OUTCOMES)[number];
export type KnowledgeIndexFailedOutcome = (typeof KNOWLEDGE_INDEX_FAILED_OUTCOMES)[number];
export type KnowledgeIndexOutcome = KnowledgeIndexOkOutcome | KnowledgeIndexFailedOutcome;

export function isKnowledgeIndexSuccess(outcome: KnowledgeIndexOutcome): outcome is KnowledgeIndexOkOutcome {
    return (KNOWLEDGE_INDEX_OK_OUTCOMES as readonly string[]).includes(outcome);
}

/** What a failed run says about itself: its outcome, then codes. Never text of the source. */
export interface KnowledgeIndexFailure {
    readonly outcome: KnowledgeIndexOutcome;
    readonly embedFailure?: string | null;
    readonly storeRefusal?: string | null;
    readonly parse?: { readonly reason?: string; readonly guardRules?: readonly string[] };
}

/**
 * The message a failed run leaves on its job: the outcome, then each code it
 * has in parentheses. A file the guard withheld names the guard's RULE IDS, so
 * the reason a document is missing from the index can be read afterwards
 * without the document; the matched text is never here.
 */
export function knowledgeIndexFailureMessage(r: KnowledgeIndexFailure): string {
    const codes = [r.embedFailure, r.storeRefusal, r.parse?.reason, r.parse?.guardRules?.join(',')];
    return `knowledge-index: ${r.outcome}${codes.map((c) => (c ? ` (${c})` : '')).join('')}`;
}

const FAILURE_MESSAGE = /^knowledge-index: ([A-Z_]+)((?: \([A-Za-z][A-Za-z0-9_.,]*\))*)$/;

/**
 * The label for a stored failure message, for a surface that must print codes
 * and nothing else. Only a message {@link knowledgeIndexFailureMessage} could
 * have written, naming an outcome of this file, is repeated. BullMQ's own
 * message for a job whose worker died is `STALLED`, and anything else (a
 * thrown error, whose text could carry anything) is `UNNAMED`.
 */
export function knowledgeIndexFailureLabel(message: string | undefined): string {
    const m = FAILURE_MESSAGE.exec(message ?? '');
    if (m && (KNOWLEDGE_INDEX_FAILED_OUTCOMES as readonly string[]).includes(m[1]!)) return `${m[1]}${m[2]}`;
    return /^job stalled more than allowable limit$/.test(message ?? '') ? 'STALLED' : 'UNNAMED';
}

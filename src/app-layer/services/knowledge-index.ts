/**
 * Index one source row into the knowledge store (vector store Phase 2.1,
 * `docs/ai-architecture/weaviate.md`). The body of the `knowledge-index` job
 * and, note by note, of `notes-index`, the only callers outside tests: chunks and their vectors are written
 * by the worker and by nothing else.
 *
 *   (tenantId, sourceModel, sourceId)
 *     │  OFF unless BOTH switches are on — the store (`VECTOR_STORE_BACKEND`)
 *     │  and an embedding route for the tenant's residency (`AI_EMBED_LOCAL_*`).
 *     │  Either missing is a NAMED failure that reads and writes nothing.
 *     ▼
 *   one transaction, under runInTenantContext and a per-source lock:
 *     read the row (KNOWLEDGE_SOURCES) → paragraph@1 chunks → make the
 *     stored KnowledgeChunk rows exactly those (keep / replace / delete)
 *     ▼
 *   the source's stored vectors for this model (VectorRepository.listSourceKeys)
 *     → the chunks whose vector is missing or of other text
 *     → embed them INDEX_EMBED_BATCH (8) at a time, input type `passage`
 *     → upsert each batch's vectors as it comes back
 *
 * ── Idempotent ─────────────────────────────────────────────────────────
 *
 * Every write is keyed by content: a chunk whose text hashes the same is kept,
 * and a chunk whose vector for this model already carries its hash is not
 * embedded again. So a second run over an unchanged source reads, compares and
 * stops — no embedding call, no write (`UNCHANGED`). A run interrupted between
 * batches (a deploy, a timeout) leaves the chunks and the vectors it finished,
 * and the next run embeds only the rest.
 *
 * ── Deletes follow the source ──────────────────────────────────────────
 *
 * Positions the source no longer has are deleted, a position whose text changed
 * is replaced (and its vectors of every model go with it by cascade), and a row
 * that is no longer indexable — gone, unapproved, soft-deleted — loses all its
 * chunks (`SOURCE_NOT_INDEXABLE`).
 *
 * ── Fails closed, never silently ───────────────────────────────────────
 *
 * Every run returns one `KnowledgeIndexOutcome` and records it on
 * `knowledge_index.runs`. A run that could not do its work says which reason
 * stopped it; none of them reads as success.
 *
 * @module app-layer/services/knowledge-index
 */
import { buildSystemContext } from '@/app-layer/context-system';
import { getVectorRepository, VectorStoreError, type VectorRecord, type VectorRepository } from '@/app-layer/repositories/VectorRepository';
import { KnowledgeChunkRepository, type StoredChunk } from '@/app-layer/repositories/KnowledgeChunkRepository';
import type { RequestContext } from '@/app-layer/types';
import {
    getEmbeddingProvider,
    INDEX_EMBED_BATCH,
    type EmbeddingFailure,
    type EmbeddingProvider,
    type EmbeddingProviderChoice,
    type EmbeddingSelection,
} from '@/lib/ai/embeddings';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import type { KnowledgeIndexOutcome } from '@/lib/knowledge/index-outcome';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { logger } from '@/lib/observability/logger';
import { recordKnowledgeIndexRun } from '@/lib/observability/integration-metrics';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { recordKnowledgeIndexParse } from '@/lib/observability/integration-metrics';
import type { DesiredChunk } from '@/app-layer/repositories/KnowledgeChunkRepository';
import { chunkStoredFile, type FileChunkDeps, type FileParseLabel } from './knowledge-file-chunks';
import { isKnowledgeSourceModel, KNOWLEDGE_SOURCES, type IndexableFile, type NotIndexableReason } from './knowledge-sources';

/**
 * The most chunks one source may hold. A source that cuts into more is
 * refused whole (`SOURCE_TOO_LARGE`), its older chunks removed, rather than
 * indexed in part: an index
 * holding the first N chunks of a document answers questions about its
 * beginning and is silent about the rest, and nothing about a hit would say
 * so. At `MAX_CHUNK_CHARS` (1,200) it is about 2.4 million characters, far
 * past any policy; a document that size belongs to the parsing service.
 */
export const MAX_CHUNKS_PER_SOURCE = 2000;

export interface KnowledgeIndexInput {
    readonly tenantId: string;
    readonly sourceModel: string;
    readonly sourceId: string;
}

export interface KnowledgeIndexResult {
    readonly outcome: KnowledgeIndexOutcome;
    /** The chunks the source cuts into now (0 when not indexable). */
    readonly chunks: number;
    readonly chunksWritten: number;
    readonly chunksDeleted: number;
    /** Chunks given a vector this run. */
    readonly embedded: number;
    /** `embed` calls made this run. */
    readonly embedCalls: number;
    /** The embedding model the vectors are filed under, when one was resolved. */
    readonly embeddingModel?: string;
    /** Why the source yields no text, for `SOURCE_NOT_INDEXABLE`. */
    readonly notIndexable?: NotIndexableReason | 'NO_WORDS';
    /** The embedding seam's reason, for `EMBED_FAILED` and `EMBEDDING_NOT_CONFIGURED`. */
    readonly embedFailure?: EmbeddingFailure | string;
    /** The vector store's reason, for `STORE_REFUSED` and `SUPERSEDED`. */
    readonly storeRefusal?: string;
    /** For `EMBED_FAILED` and `PARSE_FAILED`: whether a later attempt could succeed (a timeout, a 5xx, the parser down). */
    readonly transient?: boolean;
    /** For a `FileRecord` source that reached the parse: how it went (document parsing Phase 2.1). */
    readonly parse?: FileParseLabel;
}

/** The two seams, injectable so a test can supply the stub embedder and a chosen backend. */
export interface KnowledgeIndexDeps {
    /** `undefined` = the deployment's (`getVectorRepository()`), which is `null` when off. */
    readonly vectors?: VectorRepository | null;
    /** `undefined` = the deployment's residency-routed factory. */
    readonly embedder?: (sel: EmbeddingSelection) => EmbeddingProviderChoice;
    /** A file source's parse and byte read (`knowledge-file-chunks.ts`); `undefined` = the deployment's. */
    readonly files?: FileChunkDeps;
}

/** Failures a later attempt can clear: the service was slow, down or busy. */
const TRANSIENT_EMBED_FAILURES: ReadonlySet<EmbeddingFailure> = new Set(['TIMEOUT', 'NETWORK_ERROR', 'HTTP_STATUS']);

function empty(outcome: KnowledgeIndexOutcome, extra: Partial<KnowledgeIndexResult> = {}): KnowledgeIndexResult {
    return { outcome, chunks: 0, chunksWritten: 0, chunksDeleted: 0, embedded: 0, embedCalls: 0, ...extra };
}

/**
 * The job's context: the tenant's, as a JOB, reading and writing index rows.
 * No admin or audit authority: the job calls no usecase and writes no row a
 * permission gates — chunks are a derivative of rows the tenant already holds.
 *
 * With no `module` it holds none, so a module's chunks and vectors are hidden
 * from it by the row policy. Whoever names one has asked first whether the
 * workspace holds it (`readHeldModulesById`); this function does not.
 */
export function indexContext(tenantId: string, module?: GrantedModuleId | null): RequestContext {
    return buildSystemContext({
        tenantId,
        job: 'knowledge-index',
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        ...(module ? { heldModules: [module] } : {}),
    });
}

/** A file's chunks, cut outside the transaction from bytes that hashed to `sha256`. */
interface PreparedFile {
    readonly sha256: string;
    readonly chunks: readonly DesiredChunk[];
    readonly revision: string;
}

type ChunkPhase =
    | { readonly kind: 'not-indexable'; readonly reason: NotIndexableReason | 'NO_WORDS'; readonly deleted: number }
    /** A file source, read but not yet parsed: the caller parses it outside the transaction and comes back. */
    | { readonly kind: 'needs-file'; readonly file: IndexableFile }
    /** The file changed between the parse and the lock: a newer run owns the write. */
    | { readonly kind: 'file-changed' }
    | { readonly kind: 'too-large'; readonly chunks: number }
    | {
          readonly kind: 'chunked';
          readonly stored: readonly StoredChunk[];
          readonly written: number;
          readonly deleted: number;
      };

/** Read the source and make its stored chunks match it, in ONE transaction under the source's lock. */
async function cutAndStoreChunks(
    ctx: RequestContext,
    sourceModel: keyof typeof KNOWLEDGE_SOURCES,
    sourceId: string,
    prepared?: PreparedFile,
): Promise<ChunkPhase> {
    return runInTenantContext(ctx, async (db) => {
        await KnowledgeChunkRepository.lockSource(db, ctx, sourceModel, sourceId);
        const source = await KNOWLEDGE_SOURCES[sourceModel](db, ctx, sourceId);
        let chunks: readonly DesiredChunk[];
        let revision = PARAGRAPH_CHUNKER_REVISION;
        if (!source.indexable) {
            chunks = [];
        } else if ('file' in source) {
            // A file is parsed OUTSIDE this transaction (a parse takes minutes).
            // The first pass names the bytes; the second stores the chunks only
            // if the row still names the bytes that were parsed.
            if (!prepared) return { kind: 'needs-file', file: source.file } as const;
            if (prepared.sha256 !== source.file.sha256) return { kind: 'file-changed' } as const;
            chunks = prepared.chunks;
            revision = prepared.revision;
        } else {
            chunks = chunkParagraphs(source.text);
        }
        if (chunks.length > MAX_CHUNKS_PER_SOURCE) {
            // Its older chunks go too: they describe text the source no longer
            // holds, and keeping them would answer from a superseded version.
            await KnowledgeChunkRepository.deleteForSource(db, ctx, sourceModel, sourceId);
            return { kind: 'too-large', chunks: chunks.length } as const;
        }
        if (chunks.length === 0) {
            const deleted = await KnowledgeChunkRepository.deleteForSource(db, ctx, sourceModel, sourceId);
            return { kind: 'not-indexable', reason: source.indexable ? 'NO_WORDS' : source.reason, deleted } as const;
        }
        // One past the cap, so a source holding more rows than it may is seen
        // whole and its surplus deleted, never left behind unread.
        const existing = await KnowledgeChunkRepository.listForSource(
            db, ctx, sourceModel, sourceId, MAX_CHUNKS_PER_SOURCE + 1,
        );
        const outcome = await KnowledgeChunkRepository.reconcileSource(
            db, ctx, sourceModel, sourceId, revision, chunks, existing,
        );
        const stored = await KnowledgeChunkRepository.listForSource(db, ctx, sourceModel, sourceId, MAX_CHUNKS_PER_SOURCE);
        return { kind: 'chunked', stored, written: outcome.written, deleted: outcome.deleted } as const;
    });
}

/** The tenant's AI residency, which decides the embedding route (`getEmbeddingProvider`). */
export async function readResidency(ctx: RequestContext): Promise<EmbeddingSelection> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { aiResidency: true } }),
    );
    return { residency: settings?.aiResidency ?? null };
}

/** Embed `pending` in batches of INDEX_EMBED_BATCH and store each batch's vectors as it returns. */
async function embedAndStore(
    ctx: RequestContext,
    vectors: VectorRepository,
    provider: EmbeddingProvider,
    sourceModel: string,
    sourceId: string,
    pending: readonly StoredChunk[],
): Promise<{ embedded: number; calls: number; stop?: Partial<KnowledgeIndexResult> & { outcome: KnowledgeIndexOutcome } }> {
    let embedded = 0;
    let calls = 0;
    for (let start = 0; start < pending.length; start += INDEX_EMBED_BATCH) {
        const batch = pending.slice(start, start + INDEX_EMBED_BATCH);
        calls += 1;
        const result = await provider.embed(
            batch.map((c) => c.text),
            { inputType: 'passage' },
        );
        if (!result.ok) {
            return {
                embedded,
                calls,
                stop: { outcome: 'EMBED_FAILED', embedFailure: result.reason, transient: TRANSIENT_EMBED_FAILURES.has(result.reason) },
            };
        }
        // The provider checks the served model and the dimension; this checks
        // the two facts the store keys on, so a provider that drifted from its
        // own declaration is refused rather than filed under the wrong model.
        if (result.model !== provider.model) {
            return { embedded, calls, stop: { outcome: 'EMBED_FAILED', embedFailure: 'SERVED_MODEL_MISMATCH', transient: false } };
        }
        if (result.vectors.length !== batch.length) {
            return { embedded, calls, stop: { outcome: 'EMBED_FAILED', embedFailure: 'COUNT_MISMATCH', transient: false } };
        }
        const records: VectorRecord[] = batch.map((chunk, i) => ({
            sourceModel,
            sourceId,
            chunkIndex: chunk.chunkIndex,
            embeddingRevision: provider.model,
            contentHash: chunk.contentHash,
            embedding: result.vectors[i],
        }));
        try {
            await vectors.upsert(ctx, records);
        } catch (err) {
            if (!(err instanceof VectorStoreError)) throw err;
            const superseded = err.reason === 'CONTENT_HASH_MISMATCH' || err.reason === 'CHUNK_NOT_FOUND';
            return {
                embedded,
                calls,
                stop: { outcome: superseded ? 'SUPERSEDED' : 'STORE_REFUSED', storeRefusal: err.reason },
            };
        }
        embedded += batch.length;
    }
    return { embedded, calls };
}

/** Index one source. Never throws for a reason it can name; an unexpected fault propagates. */
export async function indexKnowledgeSource(
    input: KnowledgeIndexInput,
    deps: KnowledgeIndexDeps = {},
): Promise<KnowledgeIndexResult> {
    const { sourceModel, sourceId } = input;
    if (!isKnowledgeSourceModel(sourceModel)) return empty('UNKNOWN_SOURCE_MODEL');

    // ── Both switches, before anything is read ─────────────────────────────
    const vectors = deps.vectors === undefined ? getVectorRepository() : deps.vectors;
    if (!vectors) return empty('VECTOR_STORE_DISABLED');
    const ctx = indexContext(input.tenantId);
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    if (!choice.ok) return empty('EMBEDDING_NOT_CONFIGURED', { embedFailure: choice.reason });
    const provider = choice.provider;
    const embeddingModel = provider.model;

    // ── The chunks, in one transaction (a file: parsed between two) ─────────
    let phase = await cutAndStoreChunks(ctx, sourceModel, sourceId);
    let parse: FileParseLabel | undefined;
    if (phase.kind === 'needs-file') {
        const parserRevision = deploymentParserRevision();
        // The reader refuses a file while no parser is configured; a
        // configuration change between the two reads is caught here.
        if (parserRevision === null) {
            return empty('SOURCE_NOT_INDEXABLE', { notIndexable: 'PARSER_NOT_CONFIGURED', embeddingModel });
        }
        const cut = await chunkStoredFile(ctx, phase.file, parserRevision, deps.files);
        parse = cut.parse;
        recordKnowledgeIndexParse({ backend: cut.parse.backend, result: cut.parse.result, reason: cut.parse.reason });
        if (!cut.ok) {
            let deleted = 0;
            if (cut.removeChunks) {
                deleted = await runInTenantContext(ctx, async (db) => {
                    await KnowledgeChunkRepository.lockSource(db, ctx, sourceModel, sourceId);
                    return KnowledgeChunkRepository.deleteForSource(db, ctx, sourceModel, sourceId);
                });
            }
            return empty(cut.outcome, { chunksDeleted: deleted, transient: cut.transient, parse, embeddingModel });
        }
        phase = await cutAndStoreChunks(ctx, sourceModel, sourceId, {
            sha256: phase.file.sha256,
            chunks: cut.chunks,
            revision: cut.revision,
        });
        if (phase.kind === 'needs-file' || phase.kind === 'file-changed') {
            return empty('SUPERSEDED', { storeRefusal: 'FILE_CHANGED_DURING_PARSE', parse, embeddingModel });
        }
    }
    if (phase.kind === 'file-changed') return empty('SUPERSEDED', { storeRefusal: 'FILE_CHANGED_DURING_PARSE', embeddingModel });
    if (phase.kind === 'too-large') return empty('SOURCE_TOO_LARGE', { chunks: phase.chunks, parse, embeddingModel });
    if (phase.kind === 'not-indexable') {
        return empty('SOURCE_NOT_INDEXABLE', { chunksDeleted: phase.deleted, notIndexable: phase.reason, parse, embeddingModel });
    }

    // ── The vectors the chunks still need ───────────────────────────────────
    let stored: Awaited<ReturnType<VectorRepository['listSourceKeys']>>;
    try {
        stored = await vectors.listSourceKeys(ctx, embeddingModel, sourceModel, sourceId, {
            limit: MAX_CHUNKS_PER_SOURCE,
        });
    } catch (err) {
        if (!(err instanceof VectorStoreError)) throw err;
        return {
            ...empty('STORE_REFUSED', { storeRefusal: err.reason, embeddingModel }),
            chunks: phase.stored.length,
            chunksWritten: phase.written,
            chunksDeleted: phase.deleted,
        };
    }
    const hashAt = new Map(stored.map((k) => [k.chunkIndex, k.contentHash]));
    const pending = phase.stored.filter((c) => hashAt.get(c.chunkIndex) !== c.contentHash);

    const run = await embedAndStore(ctx, vectors, provider, sourceModel, sourceId, pending);
    const base = {
        chunks: phase.stored.length,
        chunksWritten: phase.written,
        chunksDeleted: phase.deleted,
        embedded: run.embedded,
        embedCalls: run.calls,
        embeddingModel,
        ...(parse ? { parse } : {}),
    };
    if (run.stop) return { ...base, ...run.stop };
    const changed = phase.written + phase.deleted + run.embedded > 0;
    return { ...base, outcome: changed ? 'INDEXED' : 'UNCHANGED' };
}

/** `indexKnowledgeSource`, timed, logged and counted on `knowledge_index.runs`. */
export async function indexKnowledgeSourceObserved(
    input: KnowledgeIndexInput,
    deps: KnowledgeIndexDeps = {},
): Promise<KnowledgeIndexResult> {
    const started = performance.now();
    const sourceModel = isKnowledgeSourceModel(input.sourceModel) ? input.sourceModel : 'unknown';
    try {
        const result = await indexKnowledgeSource(input, deps);
        recordKnowledgeIndexRun({
            sourceModel,
            outcome: result.outcome.toLowerCase() as Lowercase<KnowledgeIndexOutcome>,
            durationMs: performance.now() - started,
            embedded: result.embedded,
        });
        // Ids and counts only: never chunk text, never a vector.
        logger.info('knowledge_index.run', {
            component: 'knowledge-index',
            tenantId: input.tenantId,
            sourceModel,
            sourceId: input.sourceId,
            ...result,
        });
        return result;
    } catch (err) {
        recordKnowledgeIndexRun({ sourceModel, outcome: 'error', durationMs: performance.now() - started });
        throw err;
    }
}

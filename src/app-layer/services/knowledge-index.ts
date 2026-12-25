/**
 * Index one source row into the knowledge store (vector store Phase 2.1,
 * `docs/ai-architecture/weaviate.md`). The body of the `knowledge-index` job,
 * note by note of `notes-index`, and record by record of a module's own run
 * (`src/app-layer/usecases/module-knowledge.ts`), the only callers outside tests:
 * chunks and their vectors are written by the worker and by nothing else.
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
 * ── A module's source ──────────────────────────────────────────────────
 *
 * It takes the same path (Islestone module 6.5b1), with three differences. The
 * module's declaration reads it (`IndexedSource.read`), and names the scope the
 * record is in, which its chunks and their vectors carry. A record that moved to
 * another scope since its last run keeps both, brought to the new one without
 * an embedding call. And its passages go to the embedding service two at a time
 * (`MODULE_EMBED_BATCH`): a module has far more of them than GRC, and a search
 * waits for the batch before it.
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
import {
    getVectorRepository,
    vectorsFollowChunks,
    VectorStoreError,
    type VectorRecord,
    type VectorRepository,
} from '@/app-layer/repositories/VectorRepository';
import { KnowledgeChunkRepository, type ModuleSources, type StoredChunk } from '@/app-layer/repositories/KnowledgeChunkRepository';
import type { RequestContext } from '@/app-layer/types';
import {
    getEmbeddingProvider,
    INDEX_EMBED_BATCH,
    type EmbeddingFailure,
    type EmbeddingProvider,
    type EmbeddingProviderChoice,
    type EmbeddingSelection,
} from '@/lib/ai/embeddings';
import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import type { KnowledgeIndexOutcome } from '@/lib/knowledge/index-outcome';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleKnowledgeSource } from '@/lib/modules/knowledge-source-types';
import { logger } from '@/lib/observability/logger';
import { recordKnowledgeIndexRun } from '@/lib/observability/integration-metrics';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { recordKnowledgeIndexParse } from '@/lib/observability/integration-metrics';
import type { DesiredChunk } from '@/app-layer/repositories/KnowledgeChunkRepository';
import { chunkStoredFile, type FileChunkDeps, type FileParseLabel } from './knowledge-file-chunks';
import { isKnowledgeSourceModel, KNOWLEDGE_SOURCES, type IndexableFile, type NotIndexableReason, type SourceText } from './knowledge-sources';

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

/** Passages per `embed` call for a module's sources; GRC's go `INDEX_EMBED_BATCH` at a time. */
export const MODULE_EMBED_BATCH = 2;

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
    /** Kept chunks brought to the scope a module's record is in now, their vectors with them. */
    readonly chunksMoved?: number;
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

/** A source the run works on: a row GRC's list reads, or a record a module declares. */
interface IndexedSource {
    readonly model: string;
    readonly id: string;
    /** Whose it is; null = no module's. */
    readonly module: GrantedModuleId | null;
    /** The record as it is now, in the run's transaction; a module's also says in which scope. */
    read(db: PrismaTx, ctx: RequestContext): Promise<{ readonly now: SourceText; readonly moduleScopeId: string | null }>;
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
          readonly moved: number;
      };

/**
 * Bring the stored chunks of these sources to the scope their records are in
 * now, and the chunks' vectors after them, in the caller's transaction. Answers
 * how many chunks stood in another.
 */
export async function moveStoredSources(db: PrismaTx, ctx: RequestContext, of: ModuleSources, moduleScopeId: string | null): Promise<number> {
    const moved = await KnowledgeChunkRepository.takeOutOfScope(db, ctx, of, moduleScopeId);
    await vectorsFollowChunks(db, ctx, moved);
    return moved.length;
}

/** Read the source and make its stored chunks match it, in ONE transaction under the source's lock. */
async function cutAndStoreChunks(ctx: RequestContext, of: IndexedSource, prepared?: PreparedFile): Promise<ChunkPhase> {
    const { model: sourceModel, id: sourceId, module } = of;
    return runInTenantContext(ctx, async (db) => {
        await KnowledgeChunkRepository.lockSource(db, ctx, sourceModel, sourceId);
        const { now: source, moduleScopeId } = await of.read(db, ctx);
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
            db, ctx, sourceModel, sourceId, revision, chunks, existing, module ? { module, moduleScopeId } : null,
        );
        const moved = module ? await moveStoredSources(db, ctx, { module, sourceModel, sourceIds: [sourceId] }, moduleScopeId) : 0;
        const stored = await KnowledgeChunkRepository.listForSource(db, ctx, sourceModel, sourceId, MAX_CHUNKS_PER_SOURCE);
        return { kind: 'chunked', stored, written: outcome.written, deleted: outcome.deleted, moved } as const;
    });
}

/** Where one workspace's runs read and write: the job's context, the store, and the embedder of its residency. */
export interface OpenIndex {
    readonly ctx: RequestContext;
    readonly vectors: VectorRepository;
    readonly provider: EmbeddingProvider;
}

/**
 * Both of the deployment's switches, asked before any record is read: the store
 * and an embedding route for the workspace's residency.
 */
export async function openIndex(
    tenantId: string,
    module: GrantedModuleId | null,
    deps: KnowledgeIndexDeps = {},
): Promise<
    | { readonly open: true; readonly index: OpenIndex }
    | { readonly open: false; readonly outcome: 'VECTOR_STORE_DISABLED' | 'EMBEDDING_NOT_CONFIGURED'; readonly embedFailure?: string }
> {
    const vectors = deps.vectors === undefined ? getVectorRepository() : deps.vectors;
    if (!vectors) return { open: false, outcome: 'VECTOR_STORE_DISABLED' };
    const ctx = indexContext(tenantId, module);
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    if (!choice.ok) return { open: false, outcome: 'EMBEDDING_NOT_CONFIGURED', embedFailure: choice.reason };
    return { open: true, index: { ctx, vectors, provider: choice.provider } };
}

/** The tenant's AI residency, which decides the embedding route (`getEmbeddingProvider`). */
export async function readResidency(ctx: RequestContext): Promise<EmbeddingSelection> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { aiResidency: true } }),
    );
    return { residency: settings?.aiResidency ?? null };
}

/** Embed `pending` a batch at a time and store each batch's vectors as it returns. */
async function embedAndStore(
    { ctx, vectors, provider }: OpenIndex,
    { model: sourceModel, id: sourceId, module }: IndexedSource,
    pending: readonly StoredChunk[],
): Promise<{ embedded: number; calls: number; stop?: Partial<KnowledgeIndexResult> & { outcome: KnowledgeIndexOutcome } }> {
    let embedded = 0;
    let calls = 0;
    const size = module ? MODULE_EMBED_BATCH : INDEX_EMBED_BATCH;
    for (let start = 0; start < pending.length; start += size) {
        const batch = pending.slice(start, start + size);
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

/** Index one source of GRC's list. Never throws for a reason it can name; an unexpected fault propagates. */
export async function indexKnowledgeSource(
    input: KnowledgeIndexInput,
    deps: KnowledgeIndexDeps = {},
): Promise<KnowledgeIndexResult> {
    const { sourceModel, sourceId } = input;
    if (!isKnowledgeSourceModel(sourceModel)) return empty('UNKNOWN_SOURCE_MODEL');
    const opened = await openIndex(input.tenantId, null, deps);
    if (!opened.open) return empty(opened.outcome, opened.embedFailure ? { embedFailure: opened.embedFailure } : {});
    const source: IndexedSource = {
        model: sourceModel,
        id: sourceId,
        module: null,
        read: async (db, ctx) => ({ now: await KNOWLEDGE_SOURCES[sourceModel](db, ctx, sourceId), moduleScopeId: null }),
    };
    return indexSource(opened.index, source, deps.files);
}

/**
 * Index one record of a source a module declares, in an index opened for that
 * module; timed, logged and counted like GRC's. The declaration holds the scope
 * it read until the chunks that carry it are committed.
 */
export async function indexModuleSourceObserved(
    index: OpenIndex,
    module: GrantedModuleId,
    declared: ModuleKnowledgeSource,
    id: string,
): Promise<KnowledgeIndexResult> {
    const source: IndexedSource = {
        model: declared.name,
        id,
        module,
        read: async (db, ctx) => {
            const offered = (await declared.read(db, ctx, [id], { hold: true })).get(id);
            return offered
                ? { now: { indexable: true, text: offered.text }, moduleScopeId: offered.moduleScopeId }
                : { now: { indexable: false, reason: 'NOTHING_OFFERED' }, moduleScopeId: null };
        },
    };
    return observed({ tenantId: index.ctx.tenantId, sourceModel: declared.name, sourceId: id }, () => indexSource(index, source));
}

async function indexSource(index: OpenIndex, source: IndexedSource, files?: FileChunkDeps): Promise<KnowledgeIndexResult> {
    const { ctx, vectors, provider } = index;
    const { model: sourceModel, id: sourceId } = source;
    const embeddingModel = provider.model;

    // ── The chunks, in one transaction (a file: parsed between two) ─────────
    let phase = await cutAndStoreChunks(ctx, source);
    let parse: FileParseLabel | undefined;
    if (phase.kind === 'needs-file') {
        const parserRevision = deploymentParserRevision();
        // The reader refuses a file while no parser is configured; a
        // configuration change between the two reads is caught here.
        if (parserRevision === null) {
            return empty('SOURCE_NOT_INDEXABLE', { notIndexable: 'PARSER_NOT_CONFIGURED', embeddingModel });
        }
        const cut = await chunkStoredFile(ctx, phase.file, parserRevision, files);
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
        phase = await cutAndStoreChunks(ctx, source, {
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

    const counts = {
        chunks: phase.stored.length,
        chunksWritten: phase.written,
        chunksDeleted: phase.deleted,
        ...(source.module ? { chunksMoved: phase.moved } : {}),
    };

    // ── The vectors the chunks still need ───────────────────────────────────
    let stored: Awaited<ReturnType<VectorRepository['listSourceKeys']>>;
    try {
        stored = await vectors.listSourceKeys(ctx, embeddingModel, sourceModel, sourceId, {
            limit: MAX_CHUNKS_PER_SOURCE,
        });
    } catch (err) {
        if (!(err instanceof VectorStoreError)) throw err;
        return { ...empty('STORE_REFUSED', { storeRefusal: err.reason, embeddingModel }), ...counts };
    }
    const hashAt = new Map(stored.map((k) => [k.chunkIndex, k.contentHash]));
    const pending = phase.stored.filter((c) => hashAt.get(c.chunkIndex) !== c.contentHash);

    const run = await embedAndStore(index, source, pending);
    const base = {
        ...counts,
        embedded: run.embedded,
        embedCalls: run.calls,
        embeddingModel,
        ...(parse ? { parse } : {}),
    };
    if (run.stop) return { ...base, ...run.stop };
    const changed = phase.written + phase.deleted + phase.moved + run.embedded > 0;
    return { ...base, outcome: changed ? 'INDEXED' : 'UNCHANGED' };
}

/** `indexKnowledgeSource`, timed, logged and counted on `knowledge_index.runs`. */
export async function indexKnowledgeSourceObserved(
    input: KnowledgeIndexInput,
    deps: KnowledgeIndexDeps = {},
): Promise<KnowledgeIndexResult> {
    const sourceModel = isKnowledgeSourceModel(input.sourceModel) ? input.sourceModel : 'unknown';
    return observed({ ...input, sourceModel }, () => indexKnowledgeSource(input, deps));
}

/** One run, timed, logged and counted. `sourceModel` is a label of the metric: a name of a closed list. */
async function observed(input: KnowledgeIndexInput, run: () => Promise<KnowledgeIndexResult>): Promise<KnowledgeIndexResult> {
    const { tenantId, sourceModel, sourceId } = input;
    const started = performance.now();
    try {
        const result = await run();
        recordKnowledgeIndexRun({
            sourceModel,
            outcome: result.outcome.toLowerCase() as Lowercase<KnowledgeIndexOutcome>,
            durationMs: performance.now() - started,
            embedded: result.embedded,
        });
        // Ids and counts only: never chunk text, never a vector.
        logger.info('knowledge_index.run', { component: 'knowledge-index', tenantId, sourceModel, sourceId, ...result });
        return result;
    } catch (err) {
        recordKnowledgeIndexRun({ sourceModel, outcome: 'error', durationMs: performance.now() - started });
        throw err;
    }
}

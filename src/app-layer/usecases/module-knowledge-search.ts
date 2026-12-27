/**
 * Search by meaning over a module's texts in the Platform's knowledge store
 * (Islestone module 6.5c). `./module-knowledge.ts` writes them; this reads.
 *
 *   words ─ embed (input type `query`), under a deadline, no transaction open
 *         ─ the store: this workspace's passages of this module, in the scopes
 *           and of the sources the caller may read now, nearest first
 *         ─ `cite`: the live record of each, under the caller's own visibility
 *         ─ `read`: the text those records have now, cut again
 *         ─ the passages, nearest first, taken from that text; for a page of the
 *           module one a record, its nearest
 *
 * ── What a caller is shown ──────────────────────────────────────────────
 *
 * The scopes and the sources narrow the search, so that what a caller may not
 * see takes no place in it. They decide nothing. `cite` does: a passage whose
 * record it does not answer for is dropped, whatever the store says of it.
 *
 * NO STORED TEXT IS SHOWN. The store says which passage is near, by its hash;
 * the passage itself is cut from the record as it is now, and one whose hash is
 * not among today's is dropped. So what was edited out of a record is not shown
 * while the index waits for its next run, and no mark that says a record is due
 * has to be right for that.
 *
 * ── What one search may cost ────────────────────────────────────────────
 *
 * One embedding of at most `MAX_MODULE_QUERY_CHARS`, given up after
 * `QUERY_DEADLINE_MS`; statements of at most `SEARCH_STATEMENT_MS`; at most
 * `SEARCH_PASSAGES` passages and as many records read. How often one person may
 * ask is the route's limit, or the tool's.
 *
 * ── A page and a tool ───────────────────────────────────────────────────
 *
 * A page shows a person what is near and leaves the rest to them. A tool hands
 * it to a model, which answers from it, so a tool's search (`forTool`) runs only
 * as an evaluation record vouches for it (`getModuleKnowledgeMount`): with that
 * model, that similarity floor and those sources. The offer asks the same gate;
 * it is asked here again so that "no record, no search" holds for every caller.
 * And a tool is given every near passage, where a page names each record once: a
 * comment near the question must not hide what the item itself says.
 *
 * Every state in which it cannot search is a named answer, never an empty one,
 * which would read as "nothing is related". The query is in no log line.
 */
import {
    getVectorRepository,
    MAX_SEARCH_SCOPES,
    VectorStoreError,
    type VectorMatch,
    type VectorModuleRows,
    type VectorSearchQuery,
} from '@/app-layer/repositories/VectorRepository';
import { getEmbeddingProvider, type EmbeddingProvider } from '@/lib/ai/embeddings';
import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { chunkParagraphs, type TextChunk } from '@/lib/knowledge/paragraph-chunker';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleKnowledgeSource, ModuleSourceCitation, ModuleSourceText } from '@/lib/modules/knowledge-source-types';
import { MODULE_KNOWLEDGE } from '@/lib/modules/knowledge-sources';
import { logger } from '@/lib/observability/logger';

import { readResidency } from '../services/knowledge-index';
import { getModuleKnowledgeMount } from '../services/knowledge-search-mount';
import { MODULE_RETRIEVAL_K } from '../services/knowledge-search-revision';
import type { RequestContext } from '../types';
import { moduleKnowledgeOpen, type KnowledgeIndexDeps, type ModuleKnowledgeRefusal } from './module-knowledge';

/**
 * The most of a query that is embedded: about 130 tokens of English and 200 of
 * Bulgarian, some 0.2 s of the one CPU the service has in production.
 */
export const MAX_MODULE_QUERY_CHARS = 500;

/**
 * How long a caller waits for the query's vector. A question alone takes about
 * 40 ms; behind an index run's batch of two full passages, 1.4 s.
 */
export const QUERY_DEADLINE_MS = 1_500;

/** How long the database may work on one statement of the search. */
export const SEARCH_STATEMENT_MS = 1_500;

/** The most scopes one search may name. A module that has more hands over those it finds likeliest. */
export const MAX_MODULE_SCOPES = MAX_SEARCH_SCOPES;

/** Passages asked of the store. Several may be of one record, which is shown once. */
export const SEARCH_PASSAGES = MODULE_RETRIEVAL_K;

/** Why nothing was searched. The first five are states of the deployment or the workspace; `NOT_EVALUATED` is a tool's alone. */
export type ModuleSearchUnanswered = ModuleKnowledgeRefusal | 'NOT_EVALUATED' | 'QUERY_DEADLINE' | 'EMBED_FAILED' | 'STORE_REFUSED';

/** One passage near the query and the record it is on: for a page of the module, that record's nearest. */
export interface ModulePassage {
    /** The source the passage is of, by its declared name, and the record of it (for a comment, the comment). */
    readonly source: string;
    readonly id: string;
    /** What the caller opens to read it, as `cite` gave it now. */
    readonly citation: ModuleSourceCitation;
    /** Cosine similarity to the query. */
    readonly similarity: number;
    /** Which passage of that text it is, counted from 0 as the text is cut now. */
    readonly part: number;
    /** The passage, from the record's text as it is now. Written by the workspace's people: untrusted. */
    readonly text: string;
}

export type ModuleKnowledgeSearch =
    | { readonly answered: true; readonly passages: readonly ModulePassage[] }
    | { readonly answered: false; readonly reason: ModuleSearchUnanswered };

export interface ModuleSearchInput {
    readonly module: GrantedModuleId;
    readonly query: string;
    /** The module's scopes the caller may see now; with `unscoped`, also its records in none. */
    readonly scopes: readonly string[];
    readonly unscoped: boolean;
    /** Records shown, at most; for a tool, passages. */
    readonly limit: number;
    /** A passage less similar than this is not related. */
    readonly minSimilarity: number;
    /** The answer goes to a model (the header). */
    readonly forTool?: true;
    /** Of the module's sources, by name, only these; absent, every one the caller may read. */
    readonly only?: readonly string[];
    /** A record that is not an answer: the one the query was made from. */
    readonly except?: ModuleSourceCitation['record'];
}

const HAS_WORD = /[\p{L}\p{N}]/u;
const keyOf = (source: string, id: string): string => `${source}\u0000${id}`;

/** What is embedded: trimmed, bounded, never cut inside a character. */
export function moduleQueryText(raw: string): string {
    const text = raw.trim();
    return text.length <= MAX_MODULE_QUERY_CHARS ? text : text.slice(0, MAX_MODULE_QUERY_CHARS).replace(/[\uD800-\uDBFF]$/, '').trim();
}

/** The query's vector, or why there is none. Past the deadline the request is aborted and not waited for. */
async function embedQuery(provider: EmbeddingProvider, query: string): Promise<readonly number[] | 'QUERY_DEADLINE' | 'EMBED_FAILED'> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'QUERY_DEADLINE'>((resolve) => {
        timer = setTimeout(() => {
            resolve('QUERY_DEADLINE');
            abort.abort();
        }, QUERY_DEADLINE_MS);
    });
    try {
        const embedded = await Promise.race([provider.embed([query], { inputType: 'query', signal: abort.signal }), late]);
        if (embedded === 'QUERY_DEADLINE') return embedded;
        if (!embedded.ok || embedded.model !== provider.model || embedded.vectors.length !== 1) return 'EMBED_FAILED';
        return embedded.vectors[0]!;
    } finally {
        clearTimeout(timer);
    }
}

/** What an evaluation record lets a tool search for this caller, or null: no record, another workspace's evaluation, another floor. */
function vouchedFor(ctx: RequestContext, { module, minSimilarity }: ModuleSearchInput) {
    const mount = getModuleKnowledgeMount(module);
    if (mount.state !== 'MOUNTED' || mount.revision.minSimilarity !== minSimilarity) return null;
    return mount.evaluation === undefined || mount.evaluation.tenantId === ctx.tenantId ? mount : null;
}

/**
 * THE store query of a module's search by meaning. The evaluation measures
 * recall on this one (`scripts/rag-eval/probe.ts`), so its figures are about
 * the search the product runs.
 */
export function moduleVectorQuery(embeddingRevision: string, embedding: readonly number[], sourceModels: readonly string[], moduleRows: VectorModuleRows): VectorSearchQuery {
    return { embeddingRevision, embedding, k: SEARCH_PASSAGES, sourceModels, moduleRows, statementTimeoutMs: SEARCH_STATEMENT_MS };
}

/**
 * The records nearest to `query` in meaning that the caller may see now, the
 * nearest first. It throws for a fault it has no name for (the database gone).
 */
export async function searchModuleKnowledge(ctx: RequestContext, input: ModuleSearchInput, deps: KnowledgeIndexDeps = {}): Promise<ModuleKnowledgeSearch> {
    const { module, scopes, unscoped, minSimilarity } = input;
    const query = moduleQueryText(input.query);
    if (!moduleKnowledgeOpen(module)) return { answered: false, reason: 'MODULE_KNOWLEDGE_OFF' };
    if (!ctx.heldModules?.includes(module)) return { answered: false, reason: 'MODULE_NOT_HELD' };

    // A caller who may see nothing, and a query that says nothing, cost nothing.
    const vouched = input.forTool ? vouchedFor(ctx, input) : null;
    if (input.forTool && !vouched) return { answered: false, reason: 'NOT_EVALUATED' };
    const admitted = [input.only, vouched?.sources].filter((names) => names !== undefined);
    const sources = MODULE_KNOWLEDGE[module]!.sources.filter((s) => s.mayRead(ctx) && admitted.every((names) => names.includes(s.name)));
    if (!HAS_WORD.test(query) || sources.length === 0 || (scopes.length === 0 && !unscoped)) return { answered: true, passages: [] };

    const unanswered = (reason: ModuleSearchUnanswered, detail?: string): ModuleKnowledgeSearch => {
        logger.warn('module_knowledge.search_unanswered', { component: 'module-knowledge', tenantId: ctx.tenantId, module, reason, ...(detail ? { detail } : {}) });
        return { answered: false, reason };
    };
    const vectors = deps.vectors === undefined ? getVectorRepository() : deps.vectors;
    if (!vectors) return unanswered('VECTOR_STORE_DISABLED');
    const choice = (deps.embedder ?? getEmbeddingProvider)(await readResidency(ctx));
    if (!choice.ok) return unanswered('EMBEDDING_NOT_CONFIGURED', choice.reason);
    // The workspace's own route may be another model than the record is about.
    if (vouched && (choice.provider.model !== vouched.revision.embeddingModel || choice.provider.dimensions !== vouched.revision.dimensions)) {
        return unanswered('NOT_EVALUATED', 'REVISION_CHANGED');
    }

    const embedding = await embedQuery(choice.provider, query);
    if (typeof embedding === 'string') return unanswered(embedding);

    let matches: readonly VectorMatch[];
    try {
        matches = await vectors.search(ctx, moduleVectorQuery(choice.provider.model, embedding, sources.map((s) => s.name), { module, scopes, unscoped }));
    } catch (err) {
        if (!(err instanceof VectorStoreError)) throw err;
        return unanswered('STORE_REFUSED', err.reason);
    }
    const near = matches.filter((m) => m.score >= minSimilarity);
    if (near.length === 0) return { answered: true, passages: [] };
    // The primary, never a replica: a record deleted a moment ago is not shown.
    return { answered: true, passages: await runInTenantContext(ctx, (db) => passagesNow(db, ctx, sources, near, input)) };
}

/** Of these matches, nearest first, those a caller is shown: cited now, still said now, and for a page one a record. */
async function passagesNow(
    db: PrismaTx,
    ctx: RequestContext,
    sources: readonly ModuleKnowledgeSource[],
    near: readonly VectorMatch[],
    { limit, except, forTool }: ModuleSearchInput,
): Promise<ModulePassage[]> {
    const citations = new Map<string, ModuleSourceCitation>();
    const texts = new Map<string, ModuleSourceText>();
    // At most one pass a declared source, each two reads by id.
    for (const source of sources) {
        const ids = [...new Set(near.flatMap((m) => (m.sourceModel === source.name ? [m.sourceId] : [])))];
        if (ids.length === 0) continue;
        // guardrail-allow: n+1 — one pass per source of a closed list (PM has four), each a read of many ids.
        const cited = [...(await source.cite(db, ctx, ids))].filter(([, { record }]) => !(record.source === except?.source && record.id === except.id));
        // `read` asks nobody's visibility, so it is asked only for what `cite` answered for.
        for (const [id, text] of await source.read(db, ctx, cited.map(([id]) => id))) texts.set(keyOf(source.name, id), text);
        for (const [id, citation] of cited) citations.set(keyOf(source.name, id), citation);
    }

    // A text is cut when its first passage is wanted, and once: a page may be long.
    const cuts = new Map<string, readonly TextChunk[]>();
    const saysNow = (source: string, contentHash: string): { text: string; part: number } | null => {
        let cut = cuts.get(source);
        if (!cut) cuts.set(source, (cut = chunkParagraphs(texts.get(source)?.text ?? '')));
        const part = cut.findIndex((c) => c.contentHash === contentHash);
        return part === -1 ? null : { text: cut[part]!.text, part };
    };
    const shown = new Map<string, ModulePassage>();
    for (const m of near) {
        if (shown.size >= limit) break;
        const source = keyOf(m.sourceModel, m.sourceId);
        const citation = citations.get(source);
        if (!citation) continue;
        const record = keyOf(citation.record.source, citation.record.id);
        if (shown.has(record)) continue;
        const passage = saysNow(source, m.contentHash);
        // Two stored passages of one text may say the same now: they are one.
        const place = passage && forTool ? `${source}\u0000${passage.part}` : record;
        if (passage && !shown.has(place)) shown.set(place, { source: m.sourceModel, id: m.sourceId, citation, similarity: m.score, ...passage });
    }
    return [...shown.values()];
}

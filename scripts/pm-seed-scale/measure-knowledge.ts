/**
 * Search by meaning, measured on the PM module's scale seed (Islestone module
 * 6.5c; the plan's 4.7): how long a search takes, for whom, and how much of the
 * exact answer GRC's index finds beside the module's passages. The module's own
 * search reads every passage (6.5e), so there is no recall of it to measure.
 *
 *   PM_KNOWLEDGE=1 npx tsx scripts/pm-seed-scale/measure-knowledge.ts --shape 10k --vectors random
 *   PM_KNOWLEDGE=1 npx tsx scripts/pm-seed-scale/measure-knowledge.ts --shape 10k --vectors clustered
 *
 * It gives every live text of the seeded workspace its passages, as the index
 * would cut them now, with vectors that no model made, and as many passages of
 * no module as a workspace with many policies has. Then it searches with
 * `QUERIES` vectors, GRC's as the store decides (`auto`) and by each of its two
 * ways, and takes everything away again (`--keep` leaves it).
 *
 *   - `random`: no two texts are near. The hardest case for the index, and
 *     nothing like language.
 *   - `clustered`: a few hundred subjects with their texts around them, which is
 *     nearer to what a model makes of a workspace.
 *
 * What it does not say: whether what is near is related (that is 6.5d's
 * evaluation), what embedding a query costs, or what 100,000 items do to a
 * database with less memory than their vectors. The floors are the plan's: 0.95 of
 * the ten nearest, and 300 ms.
 *
 * It writes to DATABASE_URL: a seeded throwaway database, never a real one.
 */
import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { createVectorRepository, type VectorModuleRows, type VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import type { RequestContext } from '@/app-layer/types';
import { moduleKnowledgeOpen } from '@/app-layer/usecases/module-knowledge';
import { SEARCH_PASSAGES, searchModuleKnowledge } from '@/app-layer/usecases/module-knowledge-search';
import { StubEmbeddingProvider, type EmbeddingResult } from '@/lib/ai/embeddings';
import { runWithAuditContext } from '@/lib/audit-context';
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { MODULE_KNOWLEDGE } from '@/lib/modules/knowledge-sources';
import { RELATED_LIMIT } from '@/lib/pm/search/related';
import { prisma } from '@/lib/prisma';

import { seededOwner } from '../../tests/pm-perf/seeded-owner';
import { shapeOf } from './shapes';

const MODEL = 'intfloat/multilingual-e5-small';
const DIMS = 384;
const QUERIES = 200;
/** Passages of no module: enough that GRC's search goes through its own index. */
const GRC_PASSAGES = 3_000;
/** A scope of its own, of vectors alone: what a key confined to a small project may read. */
const SMALL = { scope: 'measured-small', passages: 1_500 };
const SUBJECTS = 300;
const BATCH = 500;

const option = (name: string, fallback: string) => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? fallback : process.argv[at + 1]!;
};

/** The same vectors on every run (mulberry32). */
function drawing(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
}
const next = drawing(65);
const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
const direction = () => Array.from({ length: DIMS }, normal);
const subjects = Array.from({ length: SUBJECTS }, direction);
const vectorOf: Record<string, () => number[]> = {
    random: direction,
    // Texts of one subject are at a cosine of about 0.8 to each other, as a model's near texts are.
    clustered: () => {
        const subject = subjects[Math.floor(next() * SUBJECTS)]!;
        return subject.map((x) => x + 0.5 * normal());
    },
};

interface Passage {
    sourceModel: string;
    sourceId: string;
    chunkIndex: number;
    contentHash: string;
    module: 'PM' | null;
    scope: string | null;
}

async function store(tenantId: string, passages: readonly Passage[], vector: () => number[]): Promise<void> {
    for (let from = 0; from < passages.length; from += BATCH) {
        const rows = passages.slice(from, from + BATCH).map((p) => ({ ...p, id: `measured-${randomUUID()}`, vector: `[${vector().map((x) => x.toFixed(5)).join(',')}]` }));
        const given = Prisma.sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r("id" text, "sourceModel" text, "sourceId" text, "chunkIndex" int, "contentHash" text, "module" text, "scope" text, "vector" text)`;
        await prisma.$executeRaw`
            INSERT INTO "KnowledgeChunk" ("id", "tenantId", "sourceModel", "sourceId", "chunkIndex", "text", "contentHash", "chunkerRevision", "sourceModule", "moduleScopeId", "updatedAt")
            SELECT r."id", ${tenantId}, r."sourceModel", r."sourceId", r."chunkIndex", 'measured, never read', r."contentHash", ${PARAGRAPH_CHUNKER_REVISION}, r."module"::"GrantedModule", r."scope", now() FROM ${given}`;
        await prisma.$executeRaw`
            INSERT INTO "KnowledgeChunkEmbedding" ("id", "tenantId", "chunkId", "embeddingModel", "dimensions", "contentHash", "embedding", "sourceModule", "moduleScopeId", "updatedAt")
            SELECT r."id", ${tenantId}, r."id", ${MODEL}, ${DIMS}::int, r."contentHash", r."vector"::vector, r."module"::"GrantedModule", r."scope", now() FROM ${given}`;
    }
}

/** Every live text of the module, cut as the index cuts it now. */
async function modulePassages(ctx: RequestContext): Promise<Passage[]> {
    const { tenantId } = ctx;
    const ids = (await prisma.$queryRaw<Array<{ source: string; id: string }>>`
        SELECT 'WorkItem' AS source, "id" FROM pm."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
        UNION ALL SELECT 'Page', "id" FROM pm."Page" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
        UNION ALL SELECT CASE WHEN "pageId" IS NULL THEN 'WorkItemComment' ELSE 'PageComment' END, "id" FROM pm."PmComment" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL
        ORDER BY 2`) as ReadonlyArray<{ source: string; id: string }>;
    const passages: Passage[] = [];
    for (const source of MODULE_KNOWLEDGE.PM!.sources) {
        const own = ids.filter((r) => r.source === source.name).map((r) => r.id);
        for (let from = 0; from < own.length; from += BATCH) {
            const texts = await runInTenantContext(ctx, (db) => source.read(db, ctx, own.slice(from, from + BATCH)));
            for (const [sourceId, { text, moduleScopeId }] of texts) {
                for (const [chunkIndex, { contentHash }] of chunkParagraphs(text).entries()) passages.push({ sourceModel: source.name, sourceId, chunkIndex, contentHash, module: 'PM', scope: moduleScopeId });
            }
        }
    }
    return passages;
}

const placeholders = (n: number, over: Pick<Passage, 'sourceModel' | 'module' | 'scope'>): Passage[] => Array.from({ length: n }, (_, i) => ({ ...over, sourceId: `measured-${over.scope ?? 'grc'}-${i}`, chunkIndex: 0, contentHash: 'f'.repeat(64) }));

const report = (what: string, times: number[], more = '') => {
    const sorted = [...times].sort((a, b) => a - b);
    const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!.toFixed(1).padStart(7);
    console.log(`${what.padEnd(46)} p50 ${at(0.5)} ms   p95 ${at(0.95)} ms   max ${at(1)} ms   ${more}`);
};
async function timed<T>(times: number[], act: () => Promise<T>): Promise<T> {
    const from = performance.now();
    const result = await act();
    times.push(performance.now() - from);
    return result;
}

const vectors = createVectorRepository(createPgvectorStore());

/** The store alone, by each way it has to the rows: how long it takes, and how much of the exact answer it finds. */
async function measureStore(what: string, ctx: RequestContext, queries: ReadonlyArray<readonly number[]>, over: Partial<VectorSearchQuery>): Promise<void> {
    const has = over.moduleRows ? (['exact'] as const) : (['auto', 'index', 'exact'] as const);
    const ways = has.map((strategy) => ({ strategy, times: [] as number[], ten: 0, all: 0 }));
    const whole = { ten: 0, all: 0 };
    for (const embedding of queries) {
        const query: VectorSearchQuery = { embeddingRevision: MODEL, embedding, k: SEARCH_PASSAGES, ...over };
        const answers = [];
        for (const way of ways) answers.push((await timed(way.times, () => vectors.search(ctx, { ...query, strategy: way.strategy }))).map((h) => `${h.sourceModel} ${h.sourceId} ${h.chunkIndex}`));
        const exact = answers.at(-1)!;
        whole.ten += Math.min(10, exact.length);
        whole.all += exact.length;
        for (const [i, way] of ways.entries()) {
            const got = new Set(answers[i]);
            way.ten += exact.slice(0, 10).filter((key) => got.has(key)).length;
            way.all += exact.filter((key) => got.has(key)).length;
        }
    }
    console.log(what);
    for (const { strategy, times, ten, all } of ways) report(`   ${strategy}`, times, `recall@10 ${(ten / whole.ten).toFixed(3)}   recall@${SEARCH_PASSAGES} ${(all / whole.all).toFixed(3)}`);
}

/** All of a search but the embedding: the store, `cite`, the texts as they are now, cut again. */
async function measureWhole(what: string, ctx: RequestContext, queries: ReadonlyArray<readonly number[]>, rows: Omit<VectorModuleRows, 'module'>): Promise<void> {
    const provider = new (class extends StubEmbeddingProvider {
        override readonly model = MODEL as never;
        at = 0;
        override async embed(): Promise<EmbeddingResult> {
            return { ok: true, vectors: [queries[this.at++ % queries.length]!], model: MODEL, dimensions: DIMS };
        }
    })(DIMS);
    const times: number[] = [];
    let shown = 0;
    for (let i = 0; i < queries.length; i += 1) {
        const found = await timed(times, () => searchModuleKnowledge(ctx, { module: 'PM', query: 'measured', limit: RELATED_LIMIT, minSimilarity: -1, ...rows }, { vectors, embedder: () => ({ ok: true, provider }) }));
        if (!found.answered) throw new Error(`the search did not answer: ${found.reason}`);
        shown += found.passages.length;
    }
    report(what, times, `${(shown / queries.length).toFixed(1)} records a search`);
}

async function clear(tenantId: string): Promise<void> {
    await prisma.$executeRaw`DELETE FROM "KnowledgeChunk" WHERE "tenantId" = ${tenantId} AND "id" LIKE 'measured-%'`;
}

async function main(): Promise<void> {
    const shape = shapeOf(option('shape', '10k'));
    const kind = option('vectors', 'random');
    const vector = vectorOf[kind];
    if (!vector) throw new Error('--vectors is random or clustered');
    if (!moduleKnowledgeOpen('PM')) throw new Error('run it with PM_KNOWLEDGE=1');
    const { ctx } = await seededOwner(shape);
    const { tenantId } = ctx;
    await clear(tenantId);
    const queries = Array.from({ length: QUERIES }, vector);
    const grc = { sourceModels: ['PolicyVersion'] };
    console.log(`${shape.name}, ${kind} vectors, ${QUERIES} queries one after another, k = ${SEARCH_PASSAGES}`);

    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await store(tenantId, placeholders(GRC_PASSAGES, { sourceModel: 'PolicyVersion', module: null, scope: null }), vector);
        await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "KnowledgeChunkEmbedding"');
        await measureStore(`GRC's ${GRC_PASSAGES} passages alone`, ctx, queries, grc);

        const passages = await modulePassages(ctx);
        const from = performance.now();
        await store(tenantId, [...passages, ...placeholders(SMALL.passages, { sourceModel: 'WorkItem', module: 'PM', scope: SMALL.scope })], vector);
        console.log(`${passages.length} passages of ${new Set(passages.map((p) => p.sourceId)).size} texts stored in ${((performance.now() - from) / 1000).toFixed(0)} s`);
    });
    for (const table of ['KnowledgeChunk', 'KnowledgeChunkEmbedding']) await prisma.$executeRawUnsafe(`VACUUM (ANALYZE, PARALLEL 0) "${table}"`);
    const sizes = await prisma.$queryRaw<Array<{ name: string; size: string }>>`
        SELECT relname::text AS name, pg_size_pretty(pg_relation_size(oid)) AS size FROM pg_class WHERE relname LIKE 'KnowledgeChunkEmbedding%' AND relkind IN ('r', 'i') AND pg_relation_size(oid) > 1000000 ORDER BY pg_relation_size(oid) DESC`;
    console.log(sizes.map((s) => `${s.name} ${s.size}`).join(', '));

    const projects = (await prisma.project.findMany({ where: { tenantId, deletedAt: null, archivedAt: null }, select: { id: true }, orderBy: { id: 'asc' }, take: 5_000 })).map((p) => p.id);
    const everything = { scopes: projects, unscoped: true };
    const one = { scopes: projects.slice(0, 1), unscoped: false };
    await measureStore("GRC's, beside the module's", ctx, queries, grc);
    await measureStore('the module, every project', ctx, queries, { moduleRows: { module: 'PM', ...everything } });
    await measureStore('the module, one project of the ten', ctx, queries, { moduleRows: { module: 'PM', ...one } });
    await measureStore(`the module, a scope of ${SMALL.passages} passages`, ctx, queries, { moduleRows: { module: 'PM', scopes: [SMALL.scope], unscoped: false } });
    await measureWhole('the whole search, every project', ctx, queries, everything);
    await measureWhole('the whole search, one project of the ten', ctx, queries, one);
    if (!process.argv.includes('--keep')) await clear(tenantId);
}

main()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
        console.error(err);
        process.exit(1);
    });

/**
 * A MODULE'S LARGE CORPUS DOES NOT CHANGE GRC'S SEARCH IN THE SAME WORKSPACE
 * (Islestone module 6.5a), against the real tables, the real partial HNSW
 * indexes and RLS live.
 *
 * One workspace holds 400 passages of no module and, from the second case on,
 * 3,000 of the PM module: 2,976 in one project and 24 in another. Before 6.5a
 * the store counted all 3,400 together, so a workspace that opened the PM module
 * lost the exact scan of its few policies and had them looked for in one graph
 * with every comment. The path a search took is read off the statements the
 * store sent, not guessed from the results: at this size the index finds the
 * same rows, and a test of the results alone would pass without the filter.
 * `EXACT_SCAN_MAX_ROWS` is 2,000 here, so that a few thousand rows are past it.
 *
 * A module's own rows are read exactly, however many (6.5e): an index over them
 * lost the texts that resemble no others.
 *
 * Vectors are random and written by SQL: no text and no model is needed to ask
 * which rows a search reads.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

/** Every statement the store sent through `$queryRaw`, in order. */
const mockSent: string[] = [];
jest.mock('@/lib/db/rls-middleware', () => {
    const actual = jest.requireActual('@/lib/db/rls-middleware');
    type Tx = { $queryRaw: (q: { sql: string }) => Promise<unknown> };
    const recording = (tx: Tx) =>
        new Proxy(tx, {
            get: (target, prop) =>
                prop === '$queryRaw'
                    ? (q: { sql: string }) => {
                          mockSent.push(q.sql);
                          return target.$queryRaw(q);
                      }
                    : Reflect.get(target, prop),
        });
    return {
        ...actual,
        runInTenantContext: (ctx: unknown, fn: (tx: Tx) => Promise<unknown>, ...rest: unknown[]) =>
            actual.runInTenantContext(ctx, (tx: Tx) => fn(recording(tx)), ...rest),
    };
});

jest.mock('@/app-layer/repositories/vector-search-params', () => ({
    ...jest.requireActual('@/app-layer/repositories/vector-search-params'),
    EXACT_SCAN_MAX_ROWS: 2_000,
}));

import { DB_URL, DB_AVAILABLE } from './db-helper';
import {
    createVectorRepository,
    EXACT_SCAN_MAX_ROWS,
    HNSW_SEARCH,
    type VectorModuleRows,
    type VectorSearchQuery,
} from '@/app-layer/repositories/VectorRepository';
import { buildSearchQuery, createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { prisma as appPrisma } from '@/lib/prisma';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

/** Longer than the application's five seconds: one statement here writes 500 vectors into two graphs. */
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: { maxWait: 10_000, timeout: 60_000 } });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const T = `vmc-${randomUUID().slice(0, 8)}`;
/** The model the migration's partial HNSW indexes name. */
const MODEL = 'intfloat/multilingual-e5-small';
const DIMS = 384;
const NO_MODULE_INDEX = 'KnowledgeChunkEmbedding_hnsw_e5_small_no_module_idx';
const GRC = 400;
const BIG = 2_976;
const SMALL = 24;
const K = 20;

/** A person of the workspace: holds the PM module, as every member's request does. */
const ctx = makeRequestContext('ADMIN', { tenantId: T, tenantSlug: T, userId: `${T}-user`, heldModules: ['PM'] });
const repo = createVectorRepository(createPgvectorStore());

const vector = (): number[] => Array.from({ length: DIMS }, () => Math.random() * 2 - 1);
const QUERIES = Array.from({ length: 5 }, vector);
const grcQuery = (embedding: number[]): VectorSearchQuery => ({ embeddingRevision: MODEL, embedding, k: K, sourceModels: ['PolicyVersion'] });
const pmQuery = (embedding: number[], rows: Omit<VectorModuleRows, 'module'>): VectorSearchQuery => ({
    embeddingRevision: MODEL,
    embedding,
    k: K,
    sourceModels: ['WorkItem'],
    moduleRows: { module: 'PM', ...rows },
});

/** `count` chunks with random vectors, 500 a statement, as the owning role. */
async function insertRows(prefix: string, sourceModel: string, count: number, module: 'PM' | null, scope: string | null): Promise<void> {
    for (let from = 1; from <= count; from += 500) {
        const to = Math.min(count, from + 499);
        await prisma.$executeRaw`
            INSERT INTO "KnowledgeChunk" ("id", "tenantId", "sourceModel", "sourceId", "chunkIndex", "text", "contentHash",
                                          "chunkerRevision", "sourceModule", "moduleScopeId", "updatedAt")
            SELECT ${`${T}-${prefix}-`} || i, ${T}, ${sourceModel}, ${`${prefix}-`} || i, 0, 'not read here',
                   encode(sha256((${prefix} || i)::bytea), 'hex'), 'paragraph@1', ${module}::"GrantedModule", ${scope}, now()
            FROM generate_series(${from}::int, ${to}::int) i`;
        await prisma.$executeRaw`
            INSERT INTO "KnowledgeChunkEmbedding" ("id", "tenantId", "chunkId", "embeddingModel", "dimensions", "contentHash",
                                                   "embedding", "sourceModule", "moduleScopeId", "updatedAt")
            SELECT ${`${T}-${prefix}-`} || i, ${T}, ${`${T}-${prefix}-`} || i, ${MODEL}, ${DIMS}::int,
                   encode(sha256((${prefix} || i)::bytea), 'hex'),
                   (SELECT array_agg(random() * 2 - 1) FROM generate_series(1, ${DIMS}::int) WHERE i IS NOT NULL)::vector,
                   ${module}::"GrantedModule", ${scope}, now()
            FROM generate_series(${from}::int, ${to}::int) i`;
    }
}

/** What a search returned and which scans it asked for, in order. */
async function searched(query: VectorSearchQuery) {
    mockSent.length = 0;
    const hits = await repo.search(ctx, query);
    const paths = mockSent.flatMap((sql) =>
        sql.includes('ORDER BY (e."embedding" <=>') ? ['exact'] : sql.includes('ORDER BY ((e."embedding"::vector(384))') ? ['index'] : [],
    );
    return { hits, paths };
}

/** The indexed statement's plan with every other way out closed, as the store sends it. */
async function forcedPlan(query: VectorSearchQuery): Promise<string> {
    return runInTenantContext(ctx, async (tx) => {
        await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
        await tx.$executeRaw`SET LOCAL enable_sort = off`;
        await tx.$executeRaw`SELECT set_config('hnsw.iterative_scan', ${HNSW_SEARCH.iterativeScan}, true)`;
        const rows = await tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`EXPLAIN ${buildSearchQuery(ctx, query, DIMS, 'index')}`);
        return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
}

async function cleanup(): Promise<void> {
    if (await prisma.tenant.findUnique({ where: { id: T }, select: { id: true } })) {
        await prisma.tenant.update({ where: { id: T }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
        await purgeSoftDeletedTenants({ tenantId: T });
    }
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
}

describeFn('a module’s large corpus beside GRC’s passages (pgvector, RLS live)', () => {
    let before: Awaited<ReturnType<typeof searched>>[] = [];

    beforeAll(async () => {
        // Counted together the two would be past the exact scan; apart, GRC's are far below it.
        expect(GRC).toBeLessThan(EXACT_SCAN_MAX_ROWS);
        expect(BIG).toBeGreaterThan(EXACT_SCAN_MAX_ROWS);
        await prisma.$connect();
        await cleanup();
        await createTenantWithDek({ id: T, name: T, slug: T });
        await insertRows('pv', 'PolicyVersion', GRC, null, null);
        before = [];
        for (const q of QUERIES) before.push(await searched(grcQuery(q)));
        await insertRows('big', 'WorkItem', BIG, 'PM', 'project-big');
        await insertRows('small', 'WorkItem', SMALL, 'PM', 'project-small');
        await prisma.$executeRawUnsafe('ANALYZE "KnowledgeChunkEmbedding"');
    });

    afterAll(async () => {
        await cleanup();
        await appPrisma.$disconnect();
        await prisma.$disconnect();
    });

    it('the fixture is what it claims: 400 vectors of no module and 3,000 of PM', async () => {
        const rows = await prisma.$queryRaw<Array<{ m: string | null; n: number }>>`
            SELECT "sourceModule"::text AS m, count(*)::int AS n FROM "KnowledgeChunkEmbedding" WHERE "tenantId" = ${T} GROUP BY 1 ORDER BY 1`;
        expect(rows).toEqual([{ m: 'PM', n: BIG + SMALL }, { m: null, n: GRC }]);
        expect(before.map((b) => [b.hits.length, b.paths])).toEqual(QUERIES.map(() => [K, ['exact']]));
    });

    it('GRC’s search answers exactly as before it, by the same exact scan', async () => {
        for (const [i, q] of QUERIES.entries()) expect(await searched(grcQuery(q))).toEqual(before[i]);
    });

    it('GRC’s search without a source filter finds no module’s row either', async () => {
        const { hits } = await searched({ embeddingRevision: MODEL, embedding: QUERIES[0], k: 50 });
        expect(hits).toHaveLength(50);
        expect(new Set(hits.map((h) => h.sourceModel))).toEqual(new Set(['PolicyVersion']));
    });

    it('the graph holds the rows of no module alone', async () => {
        expect(await forcedPlan(grcQuery(QUERIES[0]))).toContain(`Index Scan using "${NO_MODULE_INDEX}"`);
        expect(await forcedPlan(pmQuery(QUERIES[0], { scopes: ['project-big'], unscoped: true }))).not.toContain('hnsw');
    });

    it('who sees the large project gets its nearest rows by an exact scan, past the size at which GRC’s search takes the index', async () => {
        for (const q of QUERIES) {
            const { hits, paths } = await searched(pmQuery(q, { scopes: ['project-big', 'project-small'], unscoped: true }));
            expect(paths).toEqual(['exact']);
            expect(hits).toHaveLength(K);
            expect(hits.every((h) => h.sourceModel === 'WorkItem')).toBe(true);
        }
    });

    it('who sees only the small project gets all of its nearest rows', async () => {
        for (const q of QUERIES) {
            const { hits, paths } = await searched(pmQuery(q, { scopes: ['project-small'], unscoped: false }));
            expect(paths).toEqual(['exact']);
            expect(hits).toHaveLength(K);
            expect(hits.every((h) => h.sourceId.startsWith('small-'))).toBe(true);
        }
    });

    it('a search reads the dimension count from one row, and never from all the workspace holds', async () => {
        await searched(grcQuery(QUERIES[0]));
        const probe = mockSent.find((sql) => sql.includes('SELECT e."dimensions"'));
        expect(probe).toContain('"sourceModule" IS NULL');
        expect(probe).toMatch(/\sLIMIT 1$/);
    });

    it('a statement past the search’s own time is stopped in the database and named, and the next search has no limit (6.5c)', async () => {
        const all = pmQuery(QUERIES[0]!, { scopes: ['project-big', 'project-small'], unscoped: true });
        await expect(repo.search(ctx, { ...all, strategy: 'exact', statementTimeoutMs: 1 })).rejects.toMatchObject({ name: 'VectorStoreError', reason: 'SEARCH_TIMEOUT' });
        expect(await repo.search(ctx, { ...all, strategy: 'exact' })).toHaveLength(K);
        expect(await repo.search(ctx, { ...all, statementTimeoutMs: 30_000 })).toHaveLength(K);
    });
});

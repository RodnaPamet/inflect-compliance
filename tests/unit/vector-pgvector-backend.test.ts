/**
 * The pgvector backend, held to the two properties that do not need the
 * extension to prove: it refuses before any statement when the extension or
 * its table is absent, and every statement it sends runs inside the caller's
 * tenant transaction AND binds that tenant's id as a parameter.
 *
 * Here the transaction is a recorder, so these run without a database. The
 * behavioural half — two tenants against the real tables under RLS, with the
 * extension loaded — is tests/integration/vector-tenant-isolation.test.ts.
 */

import type { Prisma } from '@prisma/client';

type Statement = { sql: string; values: unknown[]; txn: number };
const statements: Statement[] = [];
const tenantsBound: string[] = [];
let probe: { ver: string | null; tbl: boolean } = { ver: '0.8.0', tbl: true };
/** The chunks the resolution query finds: by default, RECORD's. */
let chunks: Array<Record<string, unknown>> = [];
const START_SEQ = BigInt(41);

jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: jest.fn(async (ctx: { tenantId: string }, fn: (tx: unknown) => Promise<unknown>) => {
        tenantsBound.push(ctx.tenantId);
        const txn = tenantsBound.length;
        const record = (q: Prisma.Sql) => {
            statements.push({ sql: q.sql, values: q.values, txn });
            return q.sql;
        };
        const tx = {
            $queryRaw: jest.fn(async (q: Prisma.Sql) => {
                const sql = record(q);
                if (sql.includes('pg_extension')) return [probe];
                if (sql.includes('nextval')) return [{ seq: START_SEQ }];
                if (sql.includes('AS "chunkHash"')) return chunks;
                if (sql.includes('SELECT e."chunkId", e."contentHash"')) return chunks.filter((c) => c.prior !== null).map((c) => ({ chunkId: c.chunkId, contentHash: c.prior }));
                return [];
            }),
            $executeRaw: jest.fn(async (q: Prisma.Sql) => {
                record(q);
                return 0;
            }),
        };
        return fn(tx);
    }),
}));

import { createHash } from 'node:crypto';
import { createPgvectorStore, EXACT_FALLBACK_MAX_ROWS } from '@/app-layer/repositories/vector/pgvector-store';
import {
    EXACT_SCAN_MAX_ROWS,
    HNSW_SEARCH,
    VectorStoreError,
    type VectorModuleRows,
    type VectorRecord,
} from '@/app-layer/repositories/vector/types';
import { makeRequestContext } from '../helpers/make-context';

const CTX = makeRequestContext('ADMIN', { tenantId: 'tenant-under-test' });
const RECORD: VectorRecord = {
    sourceModel: 'PolicyVersion',
    sourceId: 'pv1',
    chunkIndex: 0,
    embeddingRevision: 'test-embed@3',
    contentHash: createHash('sha256').update('x').digest('hex'),
    embedding: [1, 0, 0],
};

beforeEach(() => {
    statements.length = 0;
    tenantsBound.length = 0;
    probe = { ver: '0.8.0', tbl: true };
    chunks = [
        {
            chunkId: 'chunk-1',
            sourceModel: 'PolicyVersion',
            sourceId: 'pv1',
            chunkIndex: 0,
            chunkHash: RECORD.contentHash,
            prior: null,
        },
    ];
});

describe('the pgvector backend fails closed until the extension and its table exist', () => {
    it.each([
        ['the extension is absent', { ver: null, tbl: false }],
        ['the extension predates iterative index scans (0.7.4)', { ver: '0.7.4', tbl: true }],
        ['the table is absent', { ver: '0.8.1', tbl: false }],
    ])('refuses PGVECTOR_NOT_INSTALLED when %s, and sends nothing after the probe', async (_label, state) => {
        probe = state;
        const store = createPgvectorStore();
        const err = await store.upsert(CTX, [RECORD]).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(VectorStoreError);
        expect((err as VectorStoreError).reason).toBe('PGVECTOR_NOT_INSTALLED');
        expect(statements).toHaveLength(1);
        expect(statements[0].sql).toContain('pg_extension');
    });

    it('asks again after a negative probe, so installing the extension needs no restart', async () => {
        probe = { ver: null, tbl: false };
        const store = createPgvectorStore();
        await store.listKeys(CTX, 'test-embed@3', 10).catch(() => undefined);
        probe = { ver: '0.10.2', tbl: true };
        await expect(store.listKeys(CTX, 'test-embed@3', 10)).resolves.toEqual([]);
    });
});

describe('every pgvector statement is the caller’s tenant’s', () => {
    it('runs each operation inside runInTenantContext for ctx, and binds ctx.tenantId in every statement on the table', async () => {
        const store = createPgvectorStore();
        await store.upsert(CTX, [RECORD]);
        await store.search(CTX, { embeddingRevision: 'test-embed@3', embedding: [1, 0, 0], k: 5 });
        await store.listKeys(CTX, 'test-embed@3', 10);
        await store.listSourceKeys(CTX, 'test-embed@3', 'PolicyVersion', 'pv1', 10);
        await store.deleteSource(CTX, 'PolicyVersion', 'pv1');
        await store.deleteTenant(CTX);
        await store.rebuildRevision(
            CTX,
            'test-embed@3',
            (async function* () {
                yield [RECORD];
            })(),
            null,
        );

        expect(new Set(tenantsBound)).toEqual(new Set([CTX.tenantId]));
        const onTable = statements.filter((s) => s.sql.includes('"KnowledgeChunkEmbedding"') && !s.sql.includes('to_regclass'));
        expect(onTable.length).toBeGreaterThanOrEqual(9);
        for (const s of onTable) {
            expect([s.sql.includes('"tenantId"'), s.values.includes(CTX.tenantId)]).toEqual([true, true]);
        }
    });

    it('never interpolates a value into SQL text: the tenant id and the vector are parameters', async () => {
        const store = createPgvectorStore();
        await store.upsert(CTX, [RECORD]);
        for (const s of statements) {
            expect(s.sql).not.toContain(CTX.tenantId);
            expect(s.sql).not.toContain('[1,0,0]');
        }
    });

    it('a rebuild deletes the rows it did not see only after its last batch', async () => {
        const store = createPgvectorStore();
        async function* failing() {
            yield [RECORD];
            throw new Error('source read failed');
        }
        await expect(store.rebuildRevision(CTX, 'test-embed@3', failing(), null)).rejects.toThrow('source read failed');
        expect(statements.some((s) => /^\s*DELETE/m.test(s.sql))).toBe(false);
    });
});

describe('a filtered search over the shared per-revision index still finds the tenant’s rows', () => {
    /** One search transaction whose revision holds 3-dimensional rows and `tenantRows` of them. */
    function searchTx(tenantRows: number, indexRows: unknown[] = []): void {
        const original = jest.requireMock('@/lib/db/rls-middleware').runInTenantContext;
        original.mockImplementationOnce(async (ctx: { tenantId: string }, fn: (tx: unknown) => Promise<unknown>) => {
            tenantsBound.push(ctx.tenantId);
            const txn = tenantsBound.length;
            const tx = {
                $queryRaw: jest.fn(async (q: Prisma.Sql) => {
                    statements.push({ sql: q.sql, values: q.values, txn });
                    if (q.sql.includes('pg_extension')) return [probe];
                    if (q.sql.includes('SELECT e."dimensions"')) return [{ dimensions: 3 }];
                    if (q.sql.includes('count(*)')) return [{ n: tenantRows }];
                    if (q.sql.includes('::vector(3))) AS distance')) return indexRows;
                    return [];
                }),
                $executeRaw: jest.fn(async () => 0),
            };
            return fn(tx);
        });
    }
    const QUERY = { embeddingRevision: 'test-embed@3', embedding: [1, 0, 0], k: 50 };
    const indexScan = (s: { sql: string }) => s.sql.includes('ORDER BY ((e."embedding"::vector(3))');
    const exactScan = (s: { sql: string }) => s.sql.includes('ORDER BY (e."embedding" <=>');

    it('turns on relaxed-order iterative index scans, bounded, in the search’s own transaction, before the ORDER BY', async () => {
        searchTx(EXACT_SCAN_MAX_ROWS + 1);
        await createPgvectorStore().search(CTX, { ...QUERY, strategy: 'index' });
        const setIdx = statements.findIndex((s) => s.sql.includes("set_config('hnsw.iterative_scan',"));
        const searchIdx = statements.findIndex(indexScan);
        expect([setIdx >= 0, searchIdx > setIdx]).toEqual([true, true]);
        expect(statements[setIdx].txn).toBe(statements[searchIdx].txn);
        expect(statements[setIdx].sql).toContain("set_config('hnsw.max_scan_tuples',");
        expect(statements[setIdx].values).toEqual(['relaxed_order', String(HNSW_SEARCH.maxScanTuples), '400']);
        // `index` is the index alone: no exact fallback, however short.
        expect(statements.some(exactScan)).toBe(false);
    });

    it('searches a tenant at or below the threshold exactly, and never touches the index settings', async () => {
        searchTx(EXACT_SCAN_MAX_ROWS);
        await createPgvectorStore().search(CTX, QUERY);
        expect([statements.some(exactScan), statements.some(indexScan)]).toEqual([true, false]);
        expect(statements.some((s) => s.sql.includes('set_config'))).toBe(false);
    });

    it('searches a larger tenant through the index, and exactly when the index came back short of k', async () => {
        searchTx(EXACT_SCAN_MAX_ROWS + 1, [{ sourceModel: 'M', sourceId: 's', chunkIndex: 0, contentHash: 'h', score: 1 }]);
        await createPgvectorStore().search(CTX, QUERY);
        const order = statements.filter((s) => indexScan(s) || exactScan(s)).map((s) => (indexScan(s) ? 'index' : 'exact'));
        expect(order).toEqual(['index', 'exact']);
    });

    it('keeps the index’s answer, short or not, for a tenant past the fallback ceiling', async () => {
        searchTx(EXACT_FALLBACK_MAX_ROWS + 1);
        await createPgvectorStore().search(CTX, QUERY);
        expect([statements.some(indexScan), statements.some(exactScan)]).toEqual([true, false]);
    });

    it('a search with a time of its own sets it first, in its own transaction, and one without sets none (6.5c)', async () => {
        searchTx(1);
        await createPgvectorStore().search(CTX, { ...QUERY, statementTimeoutMs: 1_500 });
        const own = statements.filter((s) => !s.sql.includes('pg_extension'));
        expect(own[0]!.sql).toContain("set_config('statement_timeout',");
        expect(own[0]!.values).toEqual(['1500']);
        expect(new Set(own.map((s) => s.txn)).size).toBe(1);
    });
});

describe('whose rows a statement reads (Islestone module 6.5a)', () => {
    const NO_MODULE = 'AND e."sourceModule" IS NULL';
    const PM = 'AND e."sourceModule" = ?::"GrantedModule"';
    const SCOPED = 'e."moduleScopeId" = ANY(?::text[])';
    const QUERY = { embeddingRevision: 'test-embed@3', embedding: [1, 0, 0], k: 5 };

    /** The statements of a search over stored rows of 3 dimensions, too many for the exact scan. */
    async function searchStatements(moduleRows?: VectorModuleRows): Promise<Statement[]> {
        const original = jest.requireMock('@/lib/db/rls-middleware').runInTenantContext;
        original.mockImplementationOnce(async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
            fn({
                $queryRaw: jest.fn(async (q: Prisma.Sql) => {
                    statements.push({ sql: q.sql, values: q.values, txn: 1 });
                    if (q.sql.includes('pg_extension')) return [probe];
                    if (q.sql.includes('SELECT e."dimensions"')) return [{ dimensions: 3 }];
                    if (q.sql.includes('count(*)')) return [{ n: EXACT_SCAN_MAX_ROWS + 1 }];
                    return [];
                }),
            }),
        );
        await createPgvectorStore().search(CTX, { ...QUERY, ...(moduleRows ? { moduleRows } : {}) });
        return statements.filter((s) => s.sql.includes('"KnowledgeChunkEmbedding" e'));
    }

    /** What a statement does: reads the dimension count, counts, or searches by one of the two ways. */
    const does = ({ sql }: Statement) =>
        sql.includes('SELECT e."dimensions"') ? 'dimensions' : sql.includes('count(*)') ? 'count' : sql.includes('ORDER BY (e."embedding" <=>') ? 'exact' : 'index';
    // The index comes back empty here, so the search is repeated exactly.
    const BY_SIZE = ['dimensions', 'count', 'index', 'exact'];
    // A module's rows have no index: read exactly, however many there are.
    const EXACTLY = ['dimensions', 'exact'];

    it.each<[string, VectorModuleRows | undefined, string, string[]]>([
        ['of no module when none is named', undefined, NO_MODULE, BY_SIZE],
        ['of the module in the scopes named', { module: 'PM', scopes: ['p1', 'p2'], unscoped: false }, `${PM} AND ${SCOPED}`, EXACTLY],
        ['of the module in no scope', { module: 'PM', scopes: [], unscoped: true }, `${PM} AND e."moduleScopeId" IS NULL`, EXACTLY],
        ['of the module in the scopes named and in none', { module: 'PM', scopes: ['p1'], unscoped: true }, `${PM} AND (${SCOPED} OR e."moduleScopeId" IS NULL)`, EXACTLY],
    ])('every statement of a search reads the rows %s, and no other', async (_label, rows, condition, steps) => {
        const sent = await searchStatements(rows);
        expect(sent.map(does)).toEqual(steps);
        for (const s of sent) expect(s.sql.replace(/\$\d+/g, '?')).toContain(condition);
        // Bound, never spelled into the text.
        for (const s of sent) for (const id of rows?.scopes ?? []) expect([s.sql.includes(id), s.values.some((v) => Array.isArray(v) && v.includes(id))]).toEqual([false, true]);
    });

    it('a search that admits no row sends nothing at all', async () => {
        await expect(createPgvectorStore().search(CTX, { ...QUERY, moduleRows: { module: 'PM', scopes: [], unscoped: false } })).resolves.toEqual([]);
        expect(statements).toEqual([]);
    });

    it('a write takes module and scope from the chunk it resolved, also over a stored vector', async () => {
        chunks = [{ ...chunks[0], sourceModule: 'PM', moduleScopeId: 'p1' }];
        await createPgvectorStore().upsert(CTX, [RECORD]);
        const insert = statements.find((s) => s.sql.includes('INSERT INTO'));
        expect(insert?.sql).toMatch(/"rebuildGeneration", "sourceModule", "moduleScopeId", "updatedAt"\)/);
        expect(insert?.values).toEqual(expect.arrayContaining(['PM', 'p1']));
        expect(insert?.sql).toMatch(/"sourceModule" = EXCLUDED\."sourceModule",\s+"moduleScopeId" = EXCLUDED\."moduleScopeId"/);
        // Held to the dimension count of the same module's rows.
        expect(statements.find((s) => s.sql.includes('SELECT e."dimensions"'))?.values).toContain('PM');
    });

    it.each([
        ['no module', null, NO_MODULE],
        ['the module', 'PM' as const, PM],
    ])('a rebuild of %s deletes only its rows', async (_label, module, condition) => {
        const batches = (async function* () {
            yield [RECORD];
        })();
        await createPgvectorStore().rebuildRevision(CTX, 'test-embed@3', batches, module);
        const del = statements.find((s) => /^\s*DELETE/m.test(s.sql));
        expect(del?.sql.replace(/\$\d+/g, '?')).toContain(condition);
    });
});

describe('a rebuild never erases a write that landed while it ran', () => {
    it('every write takes the shared (tenant, revision) lock before it touches the table', async () => {
        const store = createPgvectorStore();
        await store.upsert(CTX, [RECORD]);
        const lockIdx = statements.findIndex((s) => s.sql.includes('pg_advisory_xact_lock_shared('));
        const firstOnTable = statements.findIndex((s) => s.sql.includes('FROM "KnowledgeChunkEmbedding"') || s.sql.includes('INTO "KnowledgeChunkEmbedding"') || s.sql.includes('FROM "KnowledgeChunk"'));
        expect([lockIdx >= 0, lockIdx < firstOnTable]).toEqual([true, true]);
        expect(statements[lockIdx].values).toEqual([`knowledge-vector:${CTX.tenantId}`, 'test-embed@3']);
    });

    it('draws its start sequence under the exclusive lock before the first batch, and deletes only rows written before it', async () => {
        const store = createPgvectorStore();
        await store.rebuildRevision(
            CTX,
            'test-embed@3',
            (async function* () {
                yield [RECORD];
            })(),
            null,
        );
        const exclusive = statements.findIndex((s) => /pg_advisory_xact_lock\(/.test(s.sql));
        const nextval = statements.findIndex((s) => s.sql.includes('nextval'));
        const firstInsert = statements.findIndex((s) => s.sql.includes('INSERT INTO'));
        expect([exclusive >= 0, exclusive < nextval, nextval < firstInsert]).toEqual([true, true, true]);
        expect(statements[exclusive].txn).toBe(statements[nextval].txn);

        const del = statements.find((s) => /^\s*DELETE/m.test(s.sql));
        expect(del?.sql).toMatch(/"writeSeq" < \?/);
        expect(del?.values).toContain(START_SEQ);
    });

    it('a plain upsert keeps the generation a rebuild stamped rather than resetting it', async () => {
        const store = createPgvectorStore();
        await store.upsert(CTX, [RECORD]);
        const insert = statements.find((s) => s.sql.includes('INSERT INTO'));
        expect(insert?.sql).toMatch(/"rebuildGeneration" = COALESCE\(EXCLUDED\."rebuildGeneration", "KnowledgeChunkEmbedding"\."rebuildGeneration"\)/);
        expect(insert?.sql).toMatch(/"writeSeq" = EXCLUDED\."writeSeq"/);
    });
});

describe('a vector belongs to a chunk of the caller’s tenant, and the backend never reads chunk text', () => {
    it('refuses CHUNK_NOT_FOUND, and writes nothing, when a record names a chunk the tenant does not hold', async () => {
        chunks = [];
        const store = createPgvectorStore();
        const err = await store.upsert(CTX, [RECORD]).catch((e: unknown) => e);
        expect((err as VectorStoreError).reason).toBe('CHUNK_NOT_FOUND');
        expect(statements.some((s) => s.sql.includes('INSERT INTO'))).toBe(false);
        // The message names the model and position, never an id or text.
        expect((err as Error).message).not.toContain('pv1');
    });

    it('resolves the chunk in the caller’s tenant and inserts that chunk’s id, conflicting on (tenant, chunk, model)', async () => {
        const store = createPgvectorStore();
        await expect(store.upsert(CTX, [RECORD])).resolves.toEqual({ inserted: 1, updated: 0, unchanged: 0 });
        const resolve = statements.find((s) => s.sql.includes('AS "chunkHash"'));
        expect(resolve?.sql).toMatch(/WHERE c\."tenantId" = \?/);
        expect(resolve?.values).toEqual([CTX.tenantId, ['pv1'], ['PolicyVersion'], [0]]);
        const stored = statements.find((s) => s.sql.includes('SELECT e."chunkId", e."contentHash"'));
        expect(stored?.sql).toMatch(/WHERE e\."tenantId" = \?/);
        expect(stored?.values).toEqual([CTX.tenantId, RECORD.embeddingRevision, ['chunk-1']]);
        // Never one statement over both tables: a stale planner reads the vectors once for each chunk.
        expect(statements.some((s) => s.sql.includes('LEFT JOIN'))).toBe(false);
        const insert = statements.find((s) => s.sql.includes('INSERT INTO'));
        expect(insert?.values).toContain('chunk-1');
        expect(insert?.sql).toMatch(/ON CONFLICT \("tenantId", "chunkId", "embeddingModel"\)/);
    });

    it('refuses CONTENT_HASH_MISMATCH, and writes nothing, when a vector was computed from text its chunk no longer holds', async () => {
        chunks = [{ ...chunks[0], chunkHash: 'e'.repeat(64) }];
        const store = createPgvectorStore();
        const err = await store.upsert(CTX, [RECORD]).catch((e: unknown) => e);
        expect((err as VectorStoreError).reason).toBe('CONTENT_HASH_MISMATCH');
        expect(statements.some((s) => s.sql.includes('INSERT INTO'))).toBe(false);
        expect((err as Error).message).not.toContain('pv1');
        // The chunk's hash is read beside its id, in the same resolve.
        const resolve = statements.find((s) => s.sql.includes('FROM "KnowledgeChunk" c'));
        expect(resolve?.sql).toMatch(/c\."contentHash" AS "chunkHash"/);
    });

    it('counts a re-upsert of the same hash as unchanged and a moved hash as updated', async () => {
        chunks = [
            { chunkId: 'chunk-1', sourceModel: 'PolicyVersion', sourceId: 'pv1', chunkIndex: 0, chunkHash: RECORD.contentHash, prior: RECORD.contentHash },
            { chunkId: 'chunk-2', sourceModel: 'PolicyVersion', sourceId: 'pv1', chunkIndex: 1, chunkHash: RECORD.contentHash, prior: 'f'.repeat(64) },
        ];
        const store = createPgvectorStore();
        await expect(store.upsert(CTX, [RECORD, { ...RECORD, chunkIndex: 1 }])).resolves.toEqual({
            inserted: 0,
            updated: 1,
            unchanged: 1,
        });
    });

    it('no statement it sends reads or writes a text column', async () => {
        const store = createPgvectorStore();
        await store.upsert(CTX, [RECORD]);
        await store.search(CTX, { embeddingRevision: 'test-embed@3', embedding: [1, 0, 0], k: 5 });
        await store.listKeys(CTX, 'test-embed@3', 10);
        await store.listSourceKeys(CTX, 'test-embed@3', 'PolicyVersion', 'pv1', 10);
        await store.deleteSource(CTX, 'PolicyVersion', 'pv1');
        for (const s of statements) expect(s.sql).not.toMatch(/"text"/);
    });
});

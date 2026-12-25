/**
 * WHOSE A PASSAGE IS (Islestone module 6.5a), held by a real Postgres with RLS
 * live.
 *
 * Two workspaces, A and B, hold the PM module and the SAME text: one policy
 * passage of no module, and three of PM's (two in a project, one in none). No
 * product code writes a module's row yet, so the chunks are written here the
 * way the module's indexer will: through the app's client, in a context that
 * holds the module. The vectors go in through the store's own write.
 *
 *   1. Two tenants (Islestone's gate H6): neither workspace's search or raw SQL
 *      returns the other's passage, whoever asks and whatever they name.
 *   2. Losing the module hides its rows at the database: a request that does not
 *      hold PM reads, counts, writes and deletes none, whatever it asks for.
 *   3. Whose a search asks for: of no module by default, of a module only in the
 *      scopes named.
 *   4. The store takes module and scope from the chunk, and the CHECK refuses a
 *      scope without a module.
 *   5. A rebuild of one kind leaves the other's vectors.
 *   6. The statements of the build before this one still work, since its
 *      containers read and write these tables while this migration runs.
 *   7. Both key rotations reach a module's chunk, and a purge removes it.
 */
import { randomUUID } from 'crypto';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { createVectorRepository, type VectorModuleRows } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { indexContext } from '@/app-layer/services/knowledge-index';
import { reindexTenantKnowledge } from '@/app-layer/services/knowledge-reindex';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { chunkContentHash } from '@/lib/knowledge/paragraph-chunker';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { prisma as appPrisma } from '@/lib/prisma';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { elapseDekHold } from '../helpers/dek-rotation';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn().mockResolvedValue({ id: 'test-job' }) }));

const prisma = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `kmr-a-${SUITE}`;
const B = `kmr-b-${SUITE}`;
const TENANTS = [A, B];
/** Not e5's name: these vectors are the stub's, and no HNSW index has to answer for them here. */
const DIMS = 384;
const embedder = new StubEmbeddingProvider(DIMS);
const MODEL = embedder.model;
const repo = createVectorRepository(createPgvectorStore());

type Passage = { sourceModel: string; sourceId: string; chunkIndex: number; text: string; module: GrantedModuleId | null; moduleScopeId: string | null };
const PASSAGES: readonly Passage[] = [
    { sourceModel: 'PolicyVersion', sourceId: 'pv', chunkIndex: 0, text: 'Access to production is reviewed every quarter.', module: null, moduleScopeId: null },
    { sourceModel: 'WorkItem', sourceId: 'item', chunkIndex: 0, text: 'People cannot sign in after the password reset.', module: 'PM', moduleScopeId: 'project-1' },
    { sourceModel: 'WorkItem', sourceId: 'item', chunkIndex: 1, text: 'The reset mail holds an expired link.', module: 'PM', moduleScopeId: 'project-1' },
    { sourceModel: 'Page', sourceId: 'page', chunkIndex: 0, text: 'How we answer when people cannot sign in.', module: 'PM', moduleScopeId: null },
];

const holding = (tenantId: string, heldModules?: GrantedModuleId[]): RequestContext =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: `${tenantId}-user`, ...(heldModules ? { heldModules } : {}) });
const everyRow: VectorModuleRows = { module: 'PM', scopes: ['project-1'], unscoped: true };
let query: readonly number[] = [];

async function search(ctx: RequestContext, moduleRows?: VectorModuleRows): Promise<string[]> {
    const hits = await repo.search(ctx, { embeddingRevision: MODEL, embedding: query, k: 50, ...(moduleRows ? { moduleRows } : {}) });
    return hits.map((h) => `${h.sourceId}#${h.chunkIndex}`).sort();
}

async function seedWorkspace(tenantId: string): Promise<void> {
    const ctx = holding(tenantId, ['PM']);
    await runInTenantContext(ctx, (db) =>
        db.knowledgeChunk.createMany({
            data: PASSAGES.map(({ module, ...p }) => ({
                ...p,
                id: `${tenantId}-${p.sourceId}-${p.chunkIndex}`,
                tenantId,
                sourceModule: module,
                contentHash: chunkContentHash(p.text),
                chunkerRevision: 'paragraph@1',
            })),
        }),
    );
    const embedded = await embedder.embed(PASSAGES.map((p) => p.text), { inputType: 'passage' });
    if (!embedded.ok) throw new Error('the stub embeds everything');
    await repo.upsert(
        ctx,
        PASSAGES.map((p, i) => ({
            sourceModel: p.sourceModel,
            sourceId: p.sourceId,
            chunkIndex: p.chunkIndex,
            embeddingRevision: MODEL,
            contentHash: chunkContentHash(p.text),
            embedding: embedded.vectors[i],
        })),
    );
}

/** The vectors a workspace holds, as the owning role sees them: `chunk id: module/scope`. */
async function storedVectors(tenantId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<Array<{ v: string }>>`
        SELECT "chunkId" || ': ' || coalesce("sourceModule"::text, '-') || '/' || coalesce("moduleScopeId", '-') AS v
        FROM "KnowledgeChunkEmbedding" WHERE "tenantId" = ${tenantId} ORDER BY "chunkId"`;
    return rows.map((r: { v: string }) => r.v);
}

const allVectors = (tenantId: string) => [
    `${tenantId}-item-0: PM/project-1`,
    `${tenantId}-item-1: PM/project-1`,
    `${tenantId}-page-0: PM/-`,
    `${tenantId}-pv-0: -/-`,
];

async function cleanup(): Promise<void> {
    for (const { id } of await prisma.tenant.findMany({ where: { id: { in: TENANTS } }, select: { id: true } })) {
        await prisma.tenant.update({ where: { id }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
        await purgeSoftDeletedTenants({ tenantId: id });
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

describeFn('whose a passage is (pgvector, RLS live)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of TENANTS) {
            await createTenantWithDek({ id: t, name: t, slug: t });
            await seedWorkspace(t);
        }
        const asked = await embedder.embed(['people cannot sign in'], { inputType: 'query' });
        if (!asked.ok) throw new Error('the stub embeds everything');
        query = asked.vectors[0];
    });

    afterAll(async () => {
        await cleanup();
        await appPrisma.$disconnect();
        await prisma.$disconnect();
    });

    it('the store files a vector under its chunk’s module and scope', async () => {
        expect(await storedVectors(A)).toEqual(allVectors(A));
        expect(await storedVectors(B)).toEqual(allVectors(B));
    });

    describe('1. two workspaces with the same text', () => {
        it('neither search returns the other’s passage', async () => {
            for (const t of TENANTS) {
                const ctx = holding(t, ['PM']);
                const hits = await repo.search(ctx, { embeddingRevision: MODEL, embedding: query, k: 50, moduleRows: everyRow });
                expect(hits).toHaveLength(3);
                const own = await runInTenantContext(ctx, (db) =>
                    db.knowledgeChunk.findMany({ where: { tenantId: t }, select: { tenantId: true, contentHash: true }, take: 50 }),
                );
                expect(new Set(own.map((c) => c.tenantId))).toEqual(new Set([t]));
            }
        });

        it('raw SQL as app_user, naming the other workspace and the module, reads nothing', async () => {
            const seen = await runInTenantContext(holding(B, ['PM']), (db) => db.$queryRaw<Array<{ chunks: number; vectors: number }>>`
                SELECT (SELECT count(*)::int FROM "KnowledgeChunk" WHERE "tenantId" = ${A} AND "sourceModule" = 'PM') AS chunks,
                       (SELECT count(*)::int FROM "KnowledgeChunkEmbedding" WHERE "tenantId" = ${A} AND "sourceModule" = 'PM') AS vectors`);
            expect(seen).toEqual([{ chunks: 0, vectors: 0 }]);
        });
    });

    describe('2. a request that does not hold the module', () => {
        it.each([
            ['holds nothing', undefined],
            ['holds another module', ['CRM'] as GrantedModuleId[]],
        ])('%s: it finds, reads and counts no module’s row', async (_label, held) => {
            const ctx = holding(A, held);
            expect(await search(ctx, everyRow)).toEqual([]);
            expect(await search(ctx)).toEqual(['pv#0']);
            const seen = await runInTenantContext(ctx, async (db) => ({
                chunks: (await db.knowledgeChunk.findMany({ where: { tenantId: A }, select: { sourceId: true }, take: 50 })).map((c) => c.sourceId),
                vectors: await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "KnowledgeChunkEmbedding" WHERE "tenantId" = ${A}`,
            }));
            expect(seen).toEqual({ chunks: ['pv'], vectors: [{ n: 1 }] });
        });

        it('it can neither write a module’s row, nor delete one, nor take one over', async () => {
            const ctx = holding(A);
            await expect(
                runInTenantContext(ctx, (db) =>
                    db.knowledgeChunk.create({
                        data: { tenantId: A, sourceModel: 'WorkItem', sourceId: 'forged', chunkIndex: 0, text: 'x', contentHash: chunkContentHash('x'), chunkerRevision: 'paragraph@1', sourceModule: 'PM' },
                    }),
                ),
            ).rejects.toThrow(/row-level security/i);
            expect(await runInTenantContext(ctx, (db) => db.knowledgeChunk.updateMany({ where: { tenantId: A, sourceId: 'item' }, data: { sourceModule: null, moduleScopeId: null } }))).toEqual({ count: 0 });
            expect(await repo.deleteSource(ctx, 'WorkItem', 'item')).toBe(0);
            expect(await storedVectors(A)).toEqual(allVectors(A));
        });

        it('a vector of a chunk it cannot see is refused as a chunk that is not there', async () => {
            const p = PASSAGES[1];
            const record = { sourceModel: p.sourceModel, sourceId: p.sourceId, chunkIndex: 0, embeddingRevision: MODEL, contentHash: chunkContentHash(p.text), embedding: query };
            await expect(repo.upsert(holding(A), [record])).rejects.toMatchObject({ reason: 'CHUNK_NOT_FOUND' });
        });
    });

    describe('3. whose rows a search asks for', () => {
        it.each<[string, VectorModuleRows | undefined, string[]]>([
            ['no module named', undefined, ['pv#0']],
            ['a project and what stands in none', everyRow, ['item#0', 'item#1', 'page#0']],
            ['the project alone', { module: 'PM', scopes: ['project-1'], unscoped: false }, ['item#0', 'item#1']],
            ['what stands in no project', { module: 'PM', scopes: [], unscoped: true }, ['page#0']],
            ['another project', { module: 'PM', scopes: ['project-2'], unscoped: false }, []],
            ['no scope at all', { module: 'PM', scopes: [], unscoped: false }, []],
            ['another module’s, of the same scope id', { module: 'CRM', scopes: ['project-1'], unscoped: true }, []],
        ])('%s', async (_label, rows, expected) => {
            const ctx = holding(A, ['PM', 'CRM']);
            expect(await search(ctx, rows)).toEqual(expected);
        });
    });

    describe('4. the columns', () => {
        it('a scope without a module is refused on both tables', async () => {
            await expect(prisma.$executeRaw`UPDATE "KnowledgeChunk" SET "moduleScopeId" = 'x' WHERE "id" = ${`${A}-pv-0`}`).rejects.toThrow(/KnowledgeChunk_moduleScopeId_check/);
            await expect(prisma.$executeRaw`UPDATE "KnowledgeChunkEmbedding" SET "moduleScopeId" = 'x' WHERE "chunkId" = ${`${A}-pv-0`}`).rejects.toThrow(/KnowledgeChunkEmbedding_moduleScopeId_check/);
        });

        it('a second write of the same vector follows a chunk whose scope changed', async () => {
            const [, first] = PASSAGES;
            const record = { sourceModel: first.sourceModel, sourceId: first.sourceId, chunkIndex: 0, embeddingRevision: MODEL, contentHash: chunkContentHash(first.text), embedding: query };
            const move = (scope: string) => prisma.$executeRaw`UPDATE "KnowledgeChunk" SET "moduleScopeId" = ${scope} WHERE "id" = ${`${A}-item-0`}`;
            await move('project-9');
            expect(await repo.upsert(holding(A, ['PM']), [record])).toEqual({ inserted: 0, updated: 0, unchanged: 1 });
            expect(await storedVectors(A)).toContain(`${A}-item-0: PM/project-9`);
            await move('project-1');
            await repo.upsert(holding(A, ['PM']), [record]);
            expect(await storedVectors(A)).toEqual(allVectors(A));
        });
    });

    describe('5. a rebuild', () => {
        const deps = { vectors: repo, embedder: () => ({ ok: true as const, provider: embedder }) };
        const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
        let orgId = '';

        afterAll(async () => {
            if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
            else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
            await prisma.tenant.update({ where: { id: A }, data: { organizationId: null } });
            await prisma.organization.deleteMany({ where: { id: orgId } });
        });

        it('of no module leaves the module’s vectors, even in a context that sees them', async () => {
            expect(await reindexTenantKnowledge({ tenantId: A }, deps)).toMatchObject({ outcome: 'REBUILT', chunks: 1, unchanged: 1, deleted: 0 });
            // A context that holds PM sees both kinds; the batches name one.
            const r = await repo.rebuildRevision(holding(A, ['PM']), MODEL, [], { allowEmpty: true });
            expect(r.deleted).toBe(1);
            expect(await storedVectors(A)).toEqual(allVectors(A).slice(0, 3));
            expect(await reindexTenantKnowledge({ tenantId: A }, deps)).toMatchObject({ outcome: 'REBUILT', chunks: 1, inserted: 1, deleted: 0 });
            expect(await storedVectors(A)).toEqual(allVectors(A));
        });

        it('of a module the workspace does not hold is refused, and nothing is touched', async () => {
            delete process.env.MODULE_PREVIEW_PM_TENANTS;
            expect(await reindexTenantKnowledge({ tenantId: A, module: 'PM' }, deps)).toMatchObject({ outcome: 'MODULE_NOT_HELD', chunks: 0, deleted: 0 });
            expect(await storedVectors(A)).toEqual(allVectors(A));
        });

        it('of the module restores its lost vectors with module and scope, and leaves the rest', async () => {
            process.env.MODULE_PREVIEW_PM_TENANTS = A;
            orgId = (await prisma.organization.create({ data: { name: A, slug: A } })).id;
            await prisma.tenant.update({ where: { id: A }, data: { organizationId: orgId } });
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });

            await prisma.$executeRaw`DELETE FROM "KnowledgeChunkEmbedding" WHERE "tenantId" = ${A} AND "sourceModule" = 'PM'`;
            expect(await storedVectors(A)).toEqual([`${A}-pv-0: -/-`]);
            expect(await reindexTenantKnowledge({ tenantId: A, module: 'PM' }, deps)).toMatchObject({ outcome: 'REBUILT', chunks: 3, inserted: 3, deleted: 0 });
            expect(await storedVectors(A)).toEqual(allVectors(A));
            expect(await storedVectors(B)).toEqual(allVectors(B));
        });
    });

    describe('6. the build before this one, on these tables', () => {
        it('writes a chunk and its vector without naming the columns: a row of no module', async () => {
            await runInTenantContext(indexContext(B), async (db) => {
                await db.$executeRaw`
                    INSERT INTO "KnowledgeChunk" ("id", "tenantId", "sourceModel", "sourceId", "chunkIndex", "text", "contentHash", "chunkerRevision", "kind", "updatedAt")
                    VALUES (${`${B}-older-0`}, ${B}, 'PolicyVersion', 'older', 0, 'sealed', ${chunkContentHash('older')}, 'paragraph@1', 'text', now())`;
                await db.$executeRaw`
                    INSERT INTO "KnowledgeChunkEmbedding" ("id", "tenantId", "chunkId", "embeddingModel", "contentHash", "dimensions", "embedding", "rebuildGeneration", "updatedAt")
                    VALUES (${randomUUID()}, ${B}, ${`${B}-older-0`}, ${MODEL}, ${chunkContentHash('older')}, ${DIMS}::int, ${`[${query.join(',')}]`}::vector, NULL, now())`;
            });
            expect(await search(holding(B))).toEqual(['older#0', 'pv#0']);
            await prisma.$executeRaw`DELETE FROM "KnowledgeChunk" WHERE "id" = ${`${B}-older-0`}`;
        });

        it('still finds a graph for its search, which names neither kind of row', async () => {
            const plan = await runInTenantContext(indexContext(B), async (db) => {
                await db.$executeRaw`SET LOCAL enable_seqscan = off`;
                await db.$executeRaw`SET LOCAL enable_sort = off`;
                return db.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
                    EXPLAIN SELECT e."chunkId" FROM "KnowledgeChunkEmbedding" e
                    WHERE e."tenantId" = ${B} AND e."embeddingModel" = ${'intfloat/multilingual-e5-small'}
                    ORDER BY ((e."embedding"::vector(384)) <=> (${`[${query.join(',')}]`}::vector(384))) LIMIT 20`;
            });
            expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('"KnowledgeChunkEmbedding_hnsw_multilingual_e5_small_idx"');
        });
    });

    describe('7. keys and the end of a workspace', () => {
        const itemText = (tenantId: string) =>
            runInTenantContext(holding(tenantId, ['PM']), async (db) => (await db.knowledgeChunk.findUniqueOrThrow({ where: { id: `${tenantId}-item-0` } })).text);
        const raw = async (tenantId: string) =>
            (await prisma.$queryRaw<Array<{ text: string }>>`SELECT "text" FROM "KnowledgeChunk" WHERE "id" = ${`${tenantId}-item-0`}`)[0].text;

        let operator = '';

        beforeAll(async () => {
            const email = `kmr-${SUITE}@example.test`;
            operator = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        });
        afterAll(async () => {
            await deleteAuditRowsForTenants(prisma, [B]);
            await prisma.user.delete({ where: { id: operator } });
        });

        it('the workspace key’s rotation re-seals a module’s chunk', async () => {
            const sealed = await raw(B);
            await rotateTenantDek({ tenantId: B, initiatedByUserId: operator });
            await elapseDekHold(prisma, B);
            const swept = await runTenantDekRotation({ tenantId: B, initiatedByUserId: operator });
            expect(swept).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
            expect(await raw(B)).not.toBe(sealed);
            expect(await itemText(B)).toBe(PASSAGES[1].text);
        });

        it('the master key’s rotation re-seals one still under the master key', async () => {
            const legacy = encryptField(PASSAGES[1].text);
            expect(legacy).toMatch(/^v1:/);
            await prisma.$executeRaw`UPDATE "KnowledgeChunk" SET "text" = ${legacy} WHERE "id" = ${`${B}-item-0`}`;
            const swept = await runKeyRotation({ tenantId: B, initiatedByUserId: operator });
            expect(swept.totalErrors).toBe(0);
            expect(await raw(B)).not.toBe(legacy);
            expect(await itemText(B)).toBe(PASSAGES[1].text);
        });

        it('a purge removes a module’s chunks and vectors, and the other workspace keeps its own', async () => {
            await prisma.tenant.update({ where: { id: B }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
            await purgeSoftDeletedTenants({ tenantId: B });
            expect(await storedVectors(B)).toEqual([]);
            expect(await prisma.knowledgeChunk.count({ where: { tenantId: B } })).toBe(0);
            expect(await storedVectors(A)).toEqual(allVectors(A));
        });
    });
});

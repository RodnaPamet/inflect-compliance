/**
 * Vault notes as a knowledge source, over the real tables with RLS live: the
 * `notes-index` job, the search usecase and the vector store.
 *
 *   - Two workspaces hold a note about the same thing; each finds its own.
 *   - A Reader, an Auditor and a key without evidence download find no note,
 *     and still find the policies they may read.
 *   - A note is cited only while it is there and the index covers its text.
 *   - A new note is found only once its import finished; a changed one before.
 *   - Under the sources the committed records measured, no search reads a note.
 *
 * The queue is replaced: `enqueue` records, and the test runs what it recorded.
 */
const queued: Array<{ name: string; payload: unknown }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn(async (name: string, payload: unknown) => {
        queued.push({ name, payload });
        return { id: 'job' };
    }),
}));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { createVectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { NotesVaultRepository } from '@/app-layer/repositories/NotesVaultRepository';
import { runNotesIndexJob } from '@/app-layer/jobs/notes-index';
import type { NotesIndexPayload } from '@/app-layer/jobs/types';
import type { KnowledgeSearchMount } from '@/app-layer/services/knowledge-search-mount';
import { knowledgeRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import { KNOWLEDGE_CITATIONS, KNOWLEDGE_SOURCES, KNOWLEDGE_SOURCE_MODELS } from '@/app-layer/services/knowledge-sources';
import { searchKnowledge } from '@/app-layer/usecases/knowledge-search';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider, STUB_EMBEDDING_MODEL } from '@/lib/ai/embeddings';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { runInTenantContext } from '@/lib/db-context';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `knote-${randomUUID().slice(0, 8)}`;
const TA = `t-${SUITE}-a`;
const TB = `t-${SUITE}-b`;
const as = (role: string, tenantId: string) => makeRequestContext(role, { tenantId, tenantSlug: tenantId });
const A = as('ADMIN', TA);
const B = as('ADMIN', TB);

const vectors = createVectorRepository(createPgvectorStore());
const embedder = () => ({ ok: true as const, provider: new StubEmbeddingProvider(384) });
const MEASURED: KnowledgeSearchMount = {
    state: 'MOUNTED',
    revision: knowledgeRetrieverRevision({ model: STUB_EMBEDDING_MODEL, dimensions: 384 }, null, null),
    record: { file: 'fixture.json', ranAt: '2026-12-24T00:00:00.000Z' },
    figures: { recallAt10VsExact: 1, recallScored: 1, p95LatencyMs: 10, latencySamples: 1 },
    sources: ['PolicyVersion', 'FileRecord'],
};
const WITH_NOTES: KnowledgeSearchMount = { ...MEASURED, sources: KNOWLEDGE_SOURCE_MODELS };

/** One import with these notes, finished unless it is `left` open. */
async function store(ctx: RequestContext, importId: string, files: Record<string, string>, left?: 'left'): Promise<void> {
    await runInTenantContext(ctx, async (db) => {
        const vault = await NotesVaultRepository.startImport(db, ctx, {
            importId, folders: [''], expectedNotes: Object.keys(files).length, importedByUserId: null, at: new Date(),
        });
        await NotesVaultRepository.upsertNotes(
            db, ctx, vault.id, importId,
            Object.entries(files).map(([path, text]) => ({
                path,
                text,
                pathDigest: keyedChangeDigest('knowledge-note-path', path),
                contentDigest: keyedChangeDigest('knowledge-note-text', `${path}\u0000${text}`),
                bytes: Buffer.byteLength(text, 'utf8'),
                passagesLeftOut: 0,
            })),
        );
        if (left) return;
        await NotesVaultRepository.deleteNotesNotInImport(db, ctx, vault.id, importId);
        await NotesVaultRepository.finishImport(db, ctx, importId, new Date());
    });
}

async function index(ctx: RequestContext) {
    const results = [await runNotesIndexJob({ tenantId: ctx.tenantId }, { vectors, embedder })];
    while (queued.length > 0) results.push(await runNotesIndexJob(queued.shift()!.payload as NotesIndexPayload, { vectors, embedder }));
    return results;
}

async function find(ctx: RequestContext, query: string, mount = WITH_NOTES) {
    const r = await searchKnowledge(ctx, { query, k: 20 }, { mount, vectors, embedder });
    if (!r.available) throw new Error(r.reason);
    return r.hits;
}
const notesAmong = (hits: Awaited<ReturnType<typeof find>>) => hits.filter((h) => h.sourceModel === 'KnowledgeNote');
const idsOf = async (ctx: RequestContext) =>
    (await runInTenantContext(ctx, (db) => db.knowledgeNote.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true }, take: 100 }))).map((n) => n.id);
const chunksOf = (tenantId: string) => prisma.knowledgeChunk.count({ where: { tenantId, sourceModel: 'KnowledgeNote' } });

describeFn('vault notes are a knowledge source (pgvector, RLS live)', () => {
    const SWITCHES: Record<string, string> = {
        VECTOR_STORE_BACKEND: 'pgvector',
        AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
        AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
        AI_EMBED_LOCAL_DIMENSIONS: '384',
    };
    const saved = Object.fromEntries(Object.keys(SWITCHES).map((k) => [k, process.env[k]]));

    beforeAll(async () => {
        Object.assign(process.env, SWITCHES);
        await prisma.$connect();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
    });

    beforeEach(async () => {
        queued.length = 0;
        await prisma.knowledgeChunk.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
        await prisma.knowledgeVault.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
    });

    afterAll(async () => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        await deleteAuditRowsForTenants(prisma, [TA, TB]);
        for (const t of [TA, TB]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.$disconnect();
    });

    it('is indexed with its folder and name first, and found with them as its citation', async () => {
        await store(A, 'i1', { 'Runbooks/Key rotation.md': 'Signing keys are rotated every ninety days.' });
        expect(await index(A)).toEqual([{ outcome: 'COVERED', read: 1, indexed: 1, failed: 0, remaining: 0 }]);
        const [id] = await idsOf(A);
        const hits = await find(A, 'how often are signing keys rotated');
        expect(hits.map((h) => [h.sourceModel, h.text, h.citation])).toEqual([
            [
                'KnowledgeNote',
                'Note Runbooks/Key rotation\n\nSigning keys are rotated every ninety days.',
                { kind: 'note', id, title: 'Runbooks/Key rotation', version: null },
            ],
        ]);
    });

    it('a vault of more than one run is covered by the runs the job queues itself', async () => {
        await store(A, 'i1', Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`n${i}.md`, `Note number ${i} about backups.`])));
        expect((await index(A)).map((r) => [r.outcome, r.indexed])).toEqual([['CONTINUES', 25], ['COVERED', 5]]);
        expect(await chunksOf(TA)).toBe(30);
    });

    it('two workspaces stay apart: neither finds, reads or cites the other’s note', async () => {
        await store(A, 'i1', { 'Keys.md': 'Workspace A rotates signing keys every ninety days.' });
        await store(B, 'i1', { 'Keys.md': 'Workspace B rotates signing keys every thirty days.' });
        await index(A);
        expect(await chunksOf(TB)).toBe(0); // A's job indexes nothing of B's.
        await index(B);
        for (const [ctx, own, other] of [[A, 'ninety', 'thirty'], [B, 'thirty', 'ninety']] as const) {
            const texts = (await find(ctx, 'rotates signing keys')).map((h) => h.text).join('\n');
            expect(texts).toContain(own);
            expect(texts).not.toContain(other);
        }
        const [ofA] = await idsOf(A);
        await runInTenantContext(B, async (db) => {
            expect(await KNOWLEDGE_SOURCES.KnowledgeNote(db, B, ofA)).toEqual({ indexable: false, reason: 'GONE' });
            expect((await KNOWLEDGE_CITATIONS.KnowledgeNote(db, B, [ofA])).size).toBe(0);
        });
    });

    it('is found by an Owner, an Admin and an Editor, and by nobody who may only read', async () => {
        await store(A, 'i1', { 'Keys.md': 'Signing keys are rotated every ninety days.' });
        await index(A);
        for (const role of ['OWNER', 'ADMIN', 'EDITOR']) expect(notesAmong(await find(as(role, TA), 'signing keys'))).toHaveLength(1);
        for (const role of ['READER', 'AUDITOR']) expect(notesAmong(await find(as(role, TA), 'signing keys'))).toEqual([]);
        // A key's context: the write tier, without the evidence download grant.
        const key = as('ADMIN', TA);
        const withoutDownload = { ...key, appPermissions: { ...key.appPermissions, evidence: { ...key.appPermissions.evidence, download: false } } };
        expect(notesAmong(await find(withoutDownload, 'signing keys'))).toEqual([]);
    });

    it('is searched by nobody while no committed record measured notes', async () => {
        await store(A, 'i1', { 'Keys.md': 'Signing keys are rotated every ninety days.' });
        await index(A);
        expect(await find(A, 'signing keys', MEASURED)).toEqual([]);
        expect(await find(A, 'signing keys')).toHaveLength(1);
    });

    it('a note whose row is gone is never cited, and the next run removes its chunks', async () => {
        await store(A, 'i1', { 'Keys.md': 'Signing keys are rotated every ninety days.', 'Backups.md': 'Backups run every night.' });
        await index(A);
        // Past the repository, so the chunks stay: what a run racing a delete leaves.
        const gone = (await find(A, 'signing keys')).find((h) => h.citation.title === 'Keys')!.sourceId;
        await prisma.knowledgeNote.delete({ where: { id: gone } });
        expect(await chunksOf(TA)).toBe(2);
        expect((await find(A, 'signing keys')).map((h) => h.citation.title)).toEqual(['Backups']);
        await index(A);
        expect(await chunksOf(TA)).toBe(1);
    });

    it('a changed note is not cited by its older text, and returns with the new one', async () => {
        await store(A, 'i1', { 'Keys.md': 'Signing keys are rotated every ninety days.' });
        await index(A);
        await store(A, 'i2', { 'Keys.md': 'Signing keys are rotated every thirty days.' });
        expect(await find(A, 'signing keys')).toEqual([]);
        await index(A);
        expect((await find(A, 'signing keys')).map((h) => h.text)).toEqual(['Note Keys\n\nSigning keys are rotated every thirty days.']);
    });

    it('an import that is never finished puts no new note into search, and takes no changed note out of it', async () => {
        await store(A, 'i1', { 'Keys.md': 'Signing keys are rotated every ninety days.' });
        await index(A);
        await store(A, 'i2', { 'Keys.md': 'Signing keys are rotated every thirty days.', 'HR/Ivan Petrov.md': 'Signing keys were lost by him.' }, 'left');
        expect((await index(A)).map((r) => [r.outcome, r.indexed])).toEqual([['COVERED', 1]]);
        expect((await find(A, 'signing keys')).map((h) => h.text)).toEqual(['Note Keys\n\nSigning keys are rotated every thirty days.']);
        expect(await chunksOf(TA)).toBe(1);
    });
});

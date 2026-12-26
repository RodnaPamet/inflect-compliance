/**
 * Evidence files are a knowledge source (document parsing Phase 2,
 * `docs/ai-architecture/ragflow.md`), end to end against the real database:
 *
 *   1. A table in the fixture set becomes ONE table chunk holding its cells,
 *      with its page and section path; text chunks carry theirs (2.1, 2.2).
 *   2. Replacing a file replaces its chunks: the replaced file's leave, the
 *      new file's arrive (2.4).
 *   3. Purging the evidence removes the file's chunks and their vectors (2.4).
 *   4. A parse that fails is never a silent hole: a refused PDF fails the run
 *      by name and keeps what it had; a refused text file falls back to the
 *      plain chunker, labelled.
 *   5. With no parser configured, a file is not indexed (today's behaviour).
 *
 * The parser and the byte read are the two things replaced (`deps.files`):
 * the parse returns what the Docling client would, for the fixture set's SoA,
 * and the bytes are fixed ones the row's SHA-256 names. The guard, the chunker,
 * the store and the embedding (the stub) are real.
 */
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { createVectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { runKnowledgeIndexJob } from '@/app-layer/jobs/knowledge-index';
import { KNOWLEDGE_CITATIONS } from '@/app-layer/services/knowledge-sources';
import { deleteEvidence, purgeEvidence } from '@/app-layer/usecases/evidence';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';
import type { ParseResult, ParsedDocument } from '@/lib/ai/parsing';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { prisma as appPrisma } from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { getProviderByName } from '@/lib/storage/index';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `kfile-${randomUUID().slice(0, 8)}`;
const T = `t-${SUITE}`;

const SWITCHES = {
    VECTOR_STORE_BACKEND: 'pgvector',
    AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
    AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
    AI_EMBED_LOCAL_DIMENSIONS: '384',
    DOC_PARSER_BASE_URL: 'http://docling:5001',
} as const;
const saved: Record<string, string | undefined> = {};

const vectors = createVectorRepository(createPgvectorStore());
const embedder = () => ({ ok: true as const, provider: new StubEmbeddingProvider(384) });

// The fixture set's Statement of Applicability, as the parser returns it.
const SOA = JSON.parse(readFileSync(join(__dirname, '../fixtures/parse/expected/04-soa-two-page.json'), 'utf8')) as {
    tables: { rows: string[][] }[];
};
const SOA_ROWS = SOA.tables[0].rows.slice(0, 8);

function soaDocument(note: string): ParsedDocument {
    const sections = [
        { heading: 'Statement of Applicability', level: 0, page: 1, paragraphs: [] },
        { heading: 'Annex A controls', level: 1, page: 1, paragraphs: [`Version 3, approved by the Security Officer. ${note}`] },
    ];
    return {
        trust: 'UNTRUSTED',
        backend: 'docling',
        sections,
        tables: [{ page: 1, headerRows: 1, rows: SOA_ROWS }],
        text: sections.flatMap((s) => [s.heading, ...s.paragraphs]).join('\n\n'),
        pages: 2,
    };
}

let owner: ReturnType<typeof makeRequestContext>;
let uploaderId: string;
const userIds: string[] = [];

/** A STORED file held by one evidence record, as an upload leaves it (scanStatus PENDING), and the bytes its SHA-256 names. */
async function storedFile(label: string, opts: { mime?: string; evidenceId?: string; previousFileRecordId?: string } = {}) {
    const bytes = new TextEncoder().encode(`${label} ${randomUUID()}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // Really stored, so the purge can reclaim it (a delete that fails keeps the row).
    const pathKey = `tenants/${T}/knowledge-test/${randomUUID()}.pdf`;
    await getProviderByName('local').write(pathKey, Buffer.from(bytes));
    const file = await prisma.fileRecord.create({
        data: {
            tenantId: T,
            pathKey,
            originalName: `${label}.pdf`,
            mimeType: opts.mime ?? 'application/pdf',
            sizeBytes: bytes.byteLength,
            sha256,
            status: 'STORED',
            storageProvider: 'local',
            uploadedByUserId: uploaderId,
            previousFileRecordId: opts.previousFileRecordId ?? null,
        },
    });
    let evidenceId = opts.evidenceId;
    if (evidenceId) {
        await prisma.evidence.update({ where: { id: evidenceId }, data: { fileRecordId: file.id, fileVersion: { increment: 1 } } });
    } else {
        const ev = await prisma.evidence.create({
            data: { tenantId: T, type: 'FILE', title: `${label} ${SUITE}`, fileRecordId: file.id, status: 'DRAFT' },
        });
        evidenceId = ev.id;
    }
    return { fileId: file.id, evidenceId, bytes };
}

function filesDeps(bytes: Uint8Array, parse: () => ParseResult) {
    return { vectors, embedder, files: { readBytes: async () => bytes, parse: async () => parse() } };
}

async function rows(fileId: string) {
    return prisma.knowledgeChunk.findMany({
        where: { tenantId: T, sourceModel: 'FileRecord', sourceId: fileId },
        select: { chunkIndex: true, kind: true, page: true, chunkerRevision: true, id: true },
        orderBy: { chunkIndex: 'asc' },
    });
}

async function counts(fileId: string): Promise<{ chunks: number; embeddings: number }> {
    const [c] = await prisma.$queryRaw<Array<{ chunks: bigint; embeddings: bigint }>>`
        SELECT (SELECT count(*) FROM "KnowledgeChunk" WHERE "tenantId" = ${T} AND "sourceId" = ${fileId}) AS chunks,
               (SELECT count(*) FROM "KnowledgeChunkEmbedding" e JOIN "KnowledgeChunk" c ON c."id" = e."chunkId"
                 WHERE e."tenantId" = ${T} AND c."sourceId" = ${fileId}) AS embeddings`;
    return { chunks: Number(c.chunks), embeddings: Number(c.embeddings) };
}

const run = (fileId: string, deps: Parameters<typeof runKnowledgeIndexJob>[1]) =>
    runKnowledgeIndexJob({ tenantId: T, sourceModel: 'FileRecord', sourceId: fileId }, deps);

async function cleanup(): Promise<void> {
    const existing = await prisma.tenant.findMany({ where: { id: T }, select: { id: true } });
    for (const { id } of existing) {
        await prisma.tenant.update({ where: { id }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
        await purgeSoftDeletedTenants({ tenantId: id });
    }
    await deleteAuditRowsForTenants(prisma, [T]).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: T } });
    if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

describeFn('evidence files are a knowledge source (parser seam, pgvector, RLS live)', () => {
    beforeAll(async () => {
        for (const [k, v] of Object.entries(SWITCHES)) {
            saved[k] = process.env[k];
            process.env[k] = v;
        }
        await prisma.$connect();
        await cleanup();
        await createTenantWithDek({ id: T, name: T, slug: T });
        const email = `owner-${T}@example.test`;
        const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: u.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
        userIds.push(u.id);
        uploaderId = u.id;
        owner = makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: u.id });
    });

    afterAll(async () => {
        await cleanup();
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        await appPrisma.$disconnect();
        await prisma.$disconnect();
    });

    it('1. a table in the fixture set becomes one table chunk with its cells, page and section', async () => {
        const f = await storedFile('soa');
        const r = await run(f.fileId, filesDeps(f.bytes, () => ({ ok: true, document: soaDocument('one') })));
        expect(r.outcome).toBe('INDEXED');
        expect(r.parse).toEqual({ result: 'PARSED', backend: 'docling' });

        // Read back through the app client, so `text` and `sectionPath` decrypt.
        const chunks = await runInTenantContext(owner, (db) =>
            db.knowledgeChunk.findMany({
                where: { tenantId: T, sourceModel: 'FileRecord', sourceId: f.fileId },
                orderBy: { chunkIndex: 'asc' },
            }),
        );
        const tables = chunks.filter((c) => c.kind === 'table');
        expect(tables).toHaveLength(1);
        for (const cell of SOA_ROWS.flat()) expect(tables[0].text).toContain(cell);
        expect(tables[0]).toMatchObject({ page: 1, sectionPath: 'Statement of Applicability > Annex A controls' });
        expect(tables[0].chunkerRevision).toBe('sections@1+docling-serve@1.38.2+stitch@1');
        expect(chunks.filter((c) => c.kind === 'text').map((c) => c.sectionPath)).toEqual([
            'Statement of Applicability',
            'Statement of Applicability > Annex A controls',
        ]);
        // At rest, the section path is ciphertext like the text.
        const [raw] = await prisma.$queryRaw<Array<{ sectionPath: string; text: string }>>`
            SELECT "sectionPath", "text" FROM "KnowledgeChunk" WHERE "id" = ${tables[0].id}`;
        expect(raw.sectionPath).not.toContain('Annex A');
        expect(raw.text).not.toContain('Information security policies');
        expect(await counts(f.fileId)).toEqual({ chunks: chunks.length, embeddings: chunks.length });
    });

    it('2. replacing a file replaces its chunks', async () => {
        const v1 = await storedFile('replaced');
        await run(v1.fileId, filesDeps(v1.bytes, () => ({ ok: true, document: soaDocument('first version') })));
        expect((await counts(v1.fileId)).chunks).toBeGreaterThan(0);

        // The replacement path: a new file names the one it supersedes, and
        // the evidence record now holds it. Both are indexed, as it enqueues.
        const v2 = await storedFile('replacement', { evidenceId: v1.evidenceId, previousFileRecordId: v1.fileId });
        const removed = await run(v1.fileId, filesDeps(v1.bytes, () => { throw new Error('a replaced file is never parsed'); }));
        expect(removed).toMatchObject({ outcome: 'SOURCE_NOT_INDEXABLE', notIndexable: 'REPLACED' });
        expect(await counts(v1.fileId)).toEqual({ chunks: 0, embeddings: 0 });

        const added = await run(v2.fileId, filesDeps(v2.bytes, () => ({ ok: true, document: soaDocument('second version') })));
        expect(added.outcome).toBe('INDEXED');
        expect((await counts(v2.fileId)).chunks).toBe(added.chunks);
        expect((await counts(v2.fileId)).embeddings).toBe(added.chunks);
    });

    it('3. purging the evidence removes the file’s chunks and their vectors', async () => {
        const f = await storedFile('purged');
        await run(f.fileId, filesDeps(f.bytes, () => ({ ok: true, document: soaDocument('to be purged') })));
        expect((await counts(f.fileId)).embeddings).toBeGreaterThan(0);

        await deleteEvidence(owner, f.evidenceId);
        await purgeEvidence(owner, f.evidenceId);
        // The purge reclaimed the bytes and retired the row (FileRecord is a
        // soft-delete model, so its delete stamps `deletedAt`).
        expect(await prisma.fileRecord.count({ where: { id: f.fileId, deletedAt: null } })).toBe(0);
        expect(await counts(f.fileId)).toEqual({ chunks: 0, embeddings: 0 });
    });

    it('4a. a PDF the parser refuses fails the run by name, retried on an outage, and keeps its chunks', async () => {
        const f = await storedFile('outage');
        await run(f.fileId, filesDeps(f.bytes, () => ({ ok: true, document: soaDocument('before the outage') })));
        const before = await rows(f.fileId);

        const r = await run(f.fileId, filesDeps(f.bytes, () => ({
            ok: false,
            backend: 'stub',
            reason: 'UNSUPPORTED_MEDIA',
            fallbackFrom: { backend: 'docling', reason: 'UNREACHABLE' },
        })));
        expect(r).toMatchObject({ outcome: 'PARSE_FAILED', transient: true, parse: { result: 'REFUSED', backend: 'docling', reason: 'UNREACHABLE' } });
        expect(await rows(f.fileId)).toEqual(before);
    });

    it('4b. a text file the parser refuses falls back to the plain chunker, labelled', async () => {
        const f = await storedFile('notes', { mime: 'text/plain' });
        const r = await run(f.fileId, filesDeps(f.bytes, () => ({ ok: false, backend: 'docling', reason: 'PARSE_FAILED' })));
        expect(r.outcome).toBe('INDEXED');
        expect(r.parse).toEqual({ result: 'FALLBACK_PLAIN', backend: 'stub', reason: 'PARSE_FAILED' });
        expect((await rows(f.fileId)).map((c) => [c.kind, c.chunkerRevision])).toEqual([['text', 'paragraph@1']]);
    });

    it('4c. bytes that do not hash to the row are not this file, and are not indexed', async () => {
        const f = await storedFile('tampered');
        const r = await run(f.fileId, filesDeps(new TextEncoder().encode('other bytes'), () => ({ ok: true, document: soaDocument('x') })));
        expect(r).toMatchObject({ outcome: 'SOURCE_UNREADABLE', parse: { result: 'UNREADABLE', reason: 'HASH_MISMATCH' } });
        expect(await counts(f.fileId)).toEqual({ chunks: 0, embeddings: 0 });
    });

    it('4d. a file found infected is not indexed, loses what it had, and is no longer cited', async () => {
        // `storedFile` leaves PENDING, as every upload does: test 1 indexes one.
        const f = await storedFile('infected');
        await run(f.fileId, filesDeps(f.bytes, () => ({ ok: true, document: soaDocument('harmful') })));
        const cited = () => runInTenantContext(owner, (db) => KNOWLEDGE_CITATIONS.FileRecord(db, owner, [f.fileId]));
        expect([...(await cited()).keys()]).toEqual([f.fileId]);

        await prisma.fileRecord.update({ where: { id: f.fileId }, data: { scanStatus: 'INFECTED' } });
        expect([...(await cited()).keys()]).toEqual([]);
        const r = await run(f.fileId, filesDeps(f.bytes, () => { throw new Error('an infected file is never parsed'); }));
        expect(r).toMatchObject({ outcome: 'SOURCE_NOT_INDEXABLE', notIndexable: 'INFECTED' });
        expect(await counts(f.fileId)).toEqual({ chunks: 0, embeddings: 0 });
    });

    it('5. with no parser configured a file is not indexed, and loses what it had', async () => {
        const f = await storedFile('no-parser');
        await run(f.fileId, filesDeps(f.bytes, () => ({ ok: true, document: soaDocument('y') })));
        delete process.env.DOC_PARSER_BASE_URL;
        try {
            const r = await run(f.fileId, filesDeps(f.bytes, () => { throw new Error('no parse without a parser'); }));
            expect(r).toMatchObject({ outcome: 'SOURCE_NOT_INDEXABLE', notIndexable: 'PARSER_NOT_CONFIGURED' });
            expect(await counts(f.fileId)).toEqual({ chunks: 0, embeddings: 0 });
        } finally {
            process.env.DOC_PARSER_BASE_URL = SWITCHES.DOC_PARSER_BASE_URL;
        }
    });
});

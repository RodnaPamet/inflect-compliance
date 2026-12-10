/**
 * External NIS2 assessment passages: embedding and retrieval (#6288, step 2a).
 *
 * Against the real database with RLS live and pgvector: a pass embeds every
 * READY passage once and only once; the passage nearest a query is the one
 * about it; a file that is not READY is neither embedded nor returned; a
 * vector of another model is never compared; tenant B neither embeds nor
 * reads tenant A's passages; and the database refuses a model without a
 * vector. With no embedding route configured the pass is refused by name and
 * writes nothing.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import {
    countUnembeddedPassages,
    embedAssessmentPassages,
    nearestPassages,
} from '@/app-layer/services/nis2-external-passages';
import { StubEmbeddingProvider, stubVector } from '@/lib/ai/embeddings/stub-provider';
import type { EmbedOptions, EmbeddingProvider, EmbeddingResult } from '@/lib/ai/embeddings/types';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `nis2pass-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
const DIMS = 64;
let USER = '';

const ctxOf = (tenantId: string) => makeRequestContext('OWNER', { tenantId, role: 'OWNER' });

const PASSAGES = [
    'The board approves the information security policy every year.',
    'Incidents are reported to the CSIRT within twenty four hours of detection.',
    'Backups are restored and tested every quarter.',
];

/** The stub, but naming another model: its vectors must never be compared with the stub's. */
class OtherModel implements EmbeddingProvider {
    private readonly inner: StubEmbeddingProvider;
    readonly providerId: EmbeddingProvider['providerId'];
    readonly model = 'other-model';
    readonly specifier: string;
    readonly dimensions: number;
    constructor(dimensions: number) {
        this.inner = new StubEmbeddingProvider(dimensions);
        this.providerId = this.inner.providerId;
        this.specifier = `${this.inner.providerId}/other-model`;
        this.dimensions = dimensions;
    }
    async embed(texts: readonly string[], opts: EmbedOptions): Promise<EmbeddingResult> {
        const r = await this.inner.embed(texts, opts);
        return r.ok ? { ...r, model: this.model } : r;
    }
}

async function fileWithPassages(
    tenantId: string,
    assessmentId: string,
    status: 'READY' | 'PENDING',
    texts: readonly string[],
): Promise<string> {
    const record = await globalPrisma.fileRecord.create({
        data: {
            tenantId,
            pathKey: `${tenantId}/${randomUUID()}.txt`,
            originalName: 'evidence.txt',
            mimeType: 'text/plain',
            sizeBytes: 10,
            sha256: 'a'.repeat(64),
            status: 'STORED',
            scanStatus: 'CLEAN',
            uploadedByUserId: USER,
        },
    });
    const file = await globalPrisma.nis2ExternalAssessmentFile.create({
        data: {
            tenantId,
            assessmentId,
            fileRecordId: record.id,
            originalName: 'evidence.txt',
            status,
            ...(status === 'READY' ? { chunkCount: texts.length, charCount: texts.join('').length } : {}),
        },
    });
    if (texts.length > 0) {
        // Through the tenant client, so the text is encrypted as the extraction stores it.
        await runInTenantContext(ctxOf(tenantId), (db) =>
            db.nis2ExternalAssessmentChunk.createMany({
                data: texts.map((text, position) => ({ tenantId, fileId: file.id, position, kind: 'text', text })),
            }),
        );
    }
    return file.id;
}

describeFn('External NIS2 assessment passages', () => {
    const stub: EmbeddingProvider = new StubEmbeddingProvider(DIMS);
    let assessA = '';
    let assessB = '';
    let readyA = '';
    let pendingA = '';

    beforeAll(async () => {
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER = (await globalPrisma.user.create({ data: { email: `${TAG}@example.test`, emailHash: TAG } })).id;
        assessA = (await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId: A, title: 'Client A' } })).id;
        assessB = (await globalPrisma.nis2ExternalAssessment.create({ data: { tenantId: B, title: 'Client B' } })).id;
        readyA = await fileWithPassages(A, assessA, 'READY', PASSAGES);
        // A file still being read: it holds no chunks in real life, but even
        // if it did, nothing of it may be embedded or retrieved.
        pendingA = await fileWithPassages(A, assessA, 'PENDING', ['Incidents are reported to the CSIRT immediately.']);
        await fileWithPassages(B, assessB, 'READY', ['Incidents are reported to the CSIRT by tenant B.']);
    });

    afterAll(async () => {
        await globalPrisma.nis2ExternalAssessment.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await globalPrisma.fileRecord.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await deleteAuditRowsForTenants(globalPrisma, A);
        await deleteAuditRowsForTenants(globalPrisma, B);
        if (USER) await globalPrisma.user.deleteMany({ where: { id: USER } });
        await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await globalPrisma.$disconnect();
    });

    it('refuses by name when no embedding route is configured, and writes nothing', async () => {
        const result = await embedAssessmentPassages(ctxOf(A), { assessmentId: assessA });
        expect(result).toMatchObject({ ok: false, reason: 'ROUTE_REFUSED', embedded: 0 });
        expect(await countUnembeddedPassages(ctxOf(A), assessA, stub.model)).toBe(PASSAGES.length);
    });

    it("tenant B's pass over A's assessment embeds nothing", async () => {
        const result = await embedAssessmentPassages(ctxOf(B), { assessmentId: assessA }, { provider: stub });
        expect(result).toMatchObject({ ok: true, embedded: 0 });
    });

    it('embeds every READY passage once, and a second pass writes nothing', async () => {
        const first = await embedAssessmentPassages(ctxOf(A), { assessmentId: assessA }, { provider: stub });
        expect(first).toMatchObject({ ok: true, embedded: PASSAGES.length, model: stub.model });
        expect(await countUnembeddedPassages(ctxOf(A), assessA, stub.model)).toBe(0);

        const again = await embedAssessmentPassages(ctxOf(A), { assessmentId: assessA }, { provider: stub });
        expect(again).toMatchObject({ ok: true, embedded: 0, calls: 0 });

        const pending = await globalPrisma.nis2ExternalAssessmentChunk.findMany({
            where: { fileId: pendingA },
            select: { embeddingModel: true },
        });
        expect(pending).toEqual([{ embeddingModel: null }]);
    });

    it('returns the passage about the query first, from READY files only', async () => {
        const query = stubVector('incidents reported to the CSIRT', DIMS);
        const hits = await nearestPassages(ctxOf(A), assessA, stub.model, [query], 3);
        expect(hits).toHaveLength(PASSAGES.length);
        const nearest = await globalPrisma.nis2ExternalAssessmentChunk.findUniqueOrThrow({
            where: { id: hits[0].chunkId },
            select: { fileId: true, position: true },
        });
        expect(nearest).toEqual({ fileId: readyA, position: 1 });
        expect(hits.map((h) => h.queryIndex)).toEqual([0, 0, 0]);
        expect(hits[0].distance).toBeLessThanOrEqual(hits[1].distance);
    });

    it('answers several queries in one call, each with its own nearest passage', async () => {
        const hits = await nearestPassages(
            ctxOf(A),
            assessA,
            stub.model,
            [stubVector('backups restored tested', DIMS), stubVector('board approves policy', DIMS)],
            1,
        );
        const positions = await globalPrisma.nis2ExternalAssessmentChunk.findMany({
            where: { id: { in: hits.map((h) => h.chunkId) } },
            select: { id: true, position: true },
        });
        const at = new Map(positions.map((p) => [p.id, p.position]));
        expect(hits.map((h) => [h.queryIndex, at.get(h.chunkId)])).toEqual([
            [0, 2],
            [1, 0],
        ]);
    });

    it('never compares vectors of another model', async () => {
        const query = stubVector('incidents', DIMS);
        expect(await nearestPassages(ctxOf(A), assessA, 'other-model', [query], 3)).toEqual([]);
        const other = new OtherModel(DIMS);
        const reembedded = await embedAssessmentPassages(ctxOf(A), { assessmentId: assessA }, { provider: other });
        expect(reembedded).toMatchObject({ ok: true, embedded: PASSAGES.length });
        expect(await nearestPassages(ctxOf(A), assessA, stub.model, [query], 3)).toEqual([]);
        expect(await nearestPassages(ctxOf(A), assessA, 'other-model', [query], 3)).toHaveLength(PASSAGES.length);
    });

    it("tenant B reads none of A's passages, even naming A's assessment", async () => {
        const query = stubVector('incidents', DIMS);
        expect(await nearestPassages(ctxOf(B), assessA, 'other-model', [query], 5)).toEqual([]);
    });

    it('refuses a model without a vector', async () => {
        await expect(
            globalPrisma.$executeRawUnsafe(
                `UPDATE "Nis2ExternalAssessmentChunk" SET "embeddingModel" = 'x', "embedding" = NULL WHERE "fileId" = $1`,
                readyA,
            ),
        ).rejects.toThrow(/Nis2ExternalAssessmentChunk_embedding_pair/);
    });
});

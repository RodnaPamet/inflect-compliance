/**
 * Controls and saved questionnaire answers as knowledge sources, end to end
 * (vector store Phase 2.5): each enters the index through the product's own
 * write paths and leaves it through every path that makes it untrue.
 *
 *   1. A control is queued when it is created, edited, marked applicable or
 *      not, deleted (one or in bulk) and restored; the job indexes it or
 *      removes its chunks. With the index off, nothing is queued.
 *   2. A control installed from the catalogue is queued, whichever of the four
 *      install paths made it; one that was already there is not.
 *   3. Accepting a questionnaire answer queues it, and a later answer to the
 *      same question takes the earlier one out.
 *   4. The data-lifecycle purge of a soft-deleted control removes its chunks.
 *
 * A row that stopped being true is not citable from the write on, before any
 * job ran: the citation reader asks the same rules (`knowledge-sources.ts`).
 *
 * The queue is the one thing replaced: `enqueue` records its payloads instead
 * of reaching Redis, and the test runs each recorded payload the way the
 * worker would (`runKnowledgeIndexJob`), with the stub embedder.
 */

const queued: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>) => {
        queued.push({ name, payload });
        return { id: `job-${queued.length}` };
    }),
}));

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { createVectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { runKnowledgeIndexJob } from '@/app-layer/jobs/knowledge-index';
import { purgeSoftDeletedOlderThan } from '@/app-layer/jobs/data-lifecycle';
import { KNOWLEDGE_CITATIONS } from '@/app-layer/services/knowledge-sources';
import {
    bulkDeleteControl,
    createControl,
    deleteControl,
    restoreControl,
    setControlApplicability,
    updateControl,
} from '@/app-layer/usecases/control/mutations';
import { acceptQuestionnaireItem, uploadQuestionnaire } from '@/app-layer/usecases/questionnaire';
import { installControlsFromTemplate } from '@/app-layer/usecases/control/mappings';
import { bulkInstallTemplates, installPack, installSingleTemplate } from '@/app-layer/usecases/framework/install';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { runInTenantContext } from '@/lib/db-context';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { prisma as appPrisma } from '@/lib/prisma';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import type { KnowledgeIndexPayload } from '@/app-layer/jobs/types';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `kctl-${randomUUID().slice(0, 8)}`;
const T = `t-${SUITE}`;
const MODEL = 'stub-feature-hash@1';

/** Both switches ON, as the operator would set them; read on first use. */
const SWITCHES = {
    VECTOR_STORE_BACKEND: 'pgvector',
    AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
    AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
    AI_EMBED_LOCAL_DIMENSIONS: '384',
} as const;
const saved: Record<string, string | undefined> = {};

const vectors = createVectorRepository(createPgvectorStore());
const deps = { vectors, embedder: () => ({ ok: true as const, provider: new StubEmbeddingProvider(384) }) };

const userIds: string[] = [];
let owner: ReturnType<typeof makeRequestContext>;

async function makeUser(role: Role): Promise<string> {
    const email = `${role.toLowerCase()}-${T}@example.test`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: u.id, role, status: MembershipStatus.ACTIVE } });
    userIds.push(u.id);
    return u.id;
}

async function control(name: string, data: { objective?: string } = {}) {
    const c = await createControl(owner, { name: `${name} ${SUITE}`, objective: `${name} is reviewed every quarter.`, ...data });
    return c.id;
}

/** Ask one question on a questionnaire and accept the answer, as a person would. */
async function accept(question: string, answer: string) {
    const { questionnaireId } = await uploadQuestionnaire(owner, { name: `Buyer ${SUITE}`, questions: [question] });
    const item = await prisma.inboundQuestionnaireItem.findFirstOrThrow({ where: { questionnaireId }, select: { id: true } });
    await acceptQuestionnaireItem(owner, item.id, { answer });
    const [row] = await prisma.questionnaireAnswerLibrary.findMany({
        where: { tenantId: T, questionText: question },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true },
    });
    return row.id;
}

const queuedIds = () => queued.map((q) => [q.payload.sourceModel, q.payload.sourceId]);
const cite = async (sourceModel: 'Control' | 'QuestionnaireAnswerLibrary', ids: string[]) =>
    Object.fromEntries(await runInTenantContext(owner, (db) => KNOWLEDGE_CITATIONS[sourceModel](db, owner, ids)));

/** Run every queued knowledge-index payload, as the worker would, and empty the queue. */
async function drain() {
    const jobs = queued.splice(0).filter((q) => q.name === 'knowledge-index');
    const results = [];
    for (const j of jobs) results.push(await runKnowledgeIndexJob(j.payload as unknown as KnowledgeIndexPayload, deps));
    return results;
}

async function counts(sourceId: string): Promise<{ chunks: number; embeddings: number }> {
    const [c] = await prisma.$queryRaw<Array<{ chunks: bigint; embeddings: bigint }>>`
        SELECT (SELECT count(*) FROM "KnowledgeChunk" WHERE "tenantId" = ${T} AND "sourceId" = ${sourceId}) AS chunks,
               (SELECT count(*) FROM "KnowledgeChunkEmbedding" e JOIN "KnowledgeChunk" c ON c."id" = e."chunkId"
                 WHERE e."tenantId" = ${T} AND c."sourceId" = ${sourceId}) AS embeddings`;
    return { chunks: Number(c.chunks), embeddings: Number(c.embeddings) };
}

/** Five templates, the first two in a pack: enough for every way a template becomes a control. */
const TEMPLATE_CODES = [1, 2, 3, 4, 5].map((n) => `${SUITE}-T${n}`);
let templateIds: string[] = [];
async function makeCatalogue(): Promise<void> {
    for (const code of TEMPLATE_CODES) {
        const t = await prisma.controlTemplate.create({ data: { code, title: `Template ${code}`, objective: 'Installed text.' } });
        templateIds.push(t.id);
    }
    const framework = await prisma.framework.create({ data: { key: `${SUITE}-FW`, name: `Framework ${SUITE}` } });
    await prisma.frameworkPack.create({
        data: {
            key: `${SUITE}-PACK`,
            name: `Pack ${SUITE}`,
            frameworkId: framework.id,
            templateLinks: { create: templateIds.slice(0, 2).map((templateId) => ({ templateId })) },
        },
    });
}

async function dropCatalogue(): Promise<void> {
    await prisma.frameworkPack.deleteMany({ where: { key: `${SUITE}-PACK` } });
    await prisma.framework.deleteMany({ where: { key: `${SUITE}-FW` } });
    await prisma.controlTemplate.deleteMany({ where: { code: { in: TEMPLATE_CODES } } });
    templateIds = [];
}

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

describeFn('controls and saved answers are knowledge sources (pgvector, RLS live)', () => {
    beforeAll(async () => {
        for (const [k, v] of Object.entries(SWITCHES)) {
            saved[k] = process.env[k];
            process.env[k] = v;
        }
        await prisma.$connect();
        await cleanup();
        await makeCatalogue();
        await createTenantWithDek({ id: T, name: T, slug: T });
        owner = makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId: await makeUser(Role.OWNER) });
    });

    beforeEach(() => {
        queued.length = 0;
    });

    afterAll(async () => {
        await cleanup();
        await dropCatalogue();
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        await appPrisma.$disconnect();
        await prisma.$disconnect();
    });

    describe('1. a control', () => {
        it('is indexed when it is created and again when its text changes, and its status is read rather than indexed', async () => {
            const id = await control('Access');
            expect(queued).toEqual([
                { name: 'knowledge-index', payload: { tenantId: T, sourceModel: 'Control', sourceId: id, requestId: owner.requestId } },
            ]);
            const [first] = await drain();
            expect(first.outcome).toBe('INDEXED');
            expect(await counts(id)).toEqual({ chunks: first.chunks, embeddings: first.chunks });

            await updateControl(owner, id, { objective: 'Access is reviewed every month, by its owner.' });
            expect(queuedIds()).toEqual([['Control', id]]);
            const [second] = await drain();
            expect(second.outcome).toBe('INDEXED');

            const cited = await cite('Control', [id]);
            expect(cited[id]).toMatchObject({ kind: 'control', id, status: 'NOT_STARTED', version: null });
            expect(cited[id].title).toMatch(new RegExp(`^CTL-\\d+ Access ${SUITE}$`));
        });

        it('leaves the index when it is marked not applicable, and returns when it applies again', async () => {
            const id = await control('Fax');
            const [indexed] = await drain();
            await setControlApplicability(owner, id, 'NOT_APPLICABLE', 'No fax machine.');
            expect(await drain()).toEqual([expect.objectContaining({ outcome: 'SOURCE_NOT_INDEXABLE', notIndexable: 'NOT_APPLICABLE' })]);
            expect(await counts(id)).toEqual({ chunks: 0, embeddings: 0 });
            expect(await cite('Control', [id])).toEqual({});

            await setControlApplicability(owner, id, 'APPLICABLE', null);
            expect(await drain()).toEqual([expect.objectContaining({ outcome: 'INDEXED', chunks: indexed.chunks })]);
        });

        it('leaves the index when it is deleted, one at a time or in bulk, and returns when it is restored', async () => {
            const [one, two] = [await control('Backup'), await control('Restore')];
            await drain();
            await deleteControl(owner, one);
            await bulkDeleteControl(owner, [two, 'no-such-control']);
            expect(queuedIds()).toEqual([['Control', one], ['Control', two]]);
            // Not citable from the delete on, before any job ran.
            expect(await cite('Control', [one, two])).toEqual({});
            expect((await drain()).map((r) => r.notIndexable)).toEqual(['GONE', 'GONE']);
            expect([await counts(one), await counts(two)]).toEqual([{ chunks: 0, embeddings: 0 }, { chunks: 0, embeddings: 0 }]);

            await restoreControl(owner, one);
            expect(await drain()).toEqual([expect.objectContaining({ outcome: 'INDEXED' })]);
            expect((await counts(one)).chunks).toBeGreaterThan(0);
        });

        it('with the embedding route off, creating one queues nothing', async () => {
            const base = process.env.AI_EMBED_LOCAL_BASE_URL;
            delete process.env.AI_EMBED_LOCAL_BASE_URL;
            try {
                await control('Crypto');
                expect(queued).toEqual([]);
            } finally {
                process.env.AI_EMBED_LOCAL_BASE_URL = base;
            }
        });
    });

    describe('2. controls installed from the catalogue', () => {
        /** The ids of the controls these codes became, in the codes' order. */
        const installed = async (codes: string[]) => {
            const rows = await prisma.control.findMany({ where: { tenantId: T, code: { in: codes } }, select: { id: true, code: true } });
            return codes.map((code) => ['Control', rows.find((r) => r.code === code)?.id]);
        };

        it('each control an install creates is queued, and one it finds already there is not', async () => {
            const [a, b, c, d, e] = TEMPLATE_CODES;
            await installPack(owner, `${SUITE}-PACK`);
            expect([...queuedIds()].sort()).toEqual((await installed([a, b])).sort());

            queued.length = 0;
            await installSingleTemplate(owner, c);
            expect(queuedIds()).toEqual(await installed([c]));

            queued.length = 0;
            await bulkInstallTemplates(owner, [c, d]);
            expect(queuedIds()).toEqual(await installed([d]));

            queued.length = 0;
            await installControlsFromTemplate(owner, [templateIds[3], templateIds[4]]);
            expect(queuedIds()).toEqual(await installed([e]));

            queued.length = 0;
            await installSingleTemplate(owner, e);
            await installPack(owner, `${SUITE}-PACK`);
            expect(queued).toEqual([]);
        });
    });

    describe('3. a saved questionnaire answer', () => {
        it('is indexed when a person accepts it, and a later answer to the same question replaces it', async () => {
            const question = `Do you encrypt backups? ${SUITE}`;
            const older = await accept(question, 'Yes, with AES-256.');
            expect(queuedIds()).toEqual([['QuestionnaireAnswerLibrary', older]]);
            expect(await drain()).toEqual([expect.objectContaining({ outcome: 'INDEXED' })]);
            expect(await cite('QuestionnaireAnswerLibrary', [older])).toEqual({
                [older]: { kind: 'questionnaire-answer', id: older, title: question, version: null },
            });

            const newer = await accept(question, 'Yes, with AES-256, and the keys are rotated yearly.');
            expect(newer).not.toBe(older);
            // Both: the new answer, and the one its arrival takes out.
            expect(queuedIds()).toEqual([
                ['QuestionnaireAnswerLibrary', newer],
                ['QuestionnaireAnswerLibrary', older],
            ]);
            // The older one is not citable from that moment, before any job ran.
            expect(Object.keys(await cite('QuestionnaireAnswerLibrary', [older, newer]))).toEqual([newer]);
            expect((await drain()).map((r) => [r.outcome, r.notIndexable ?? null])).toEqual([
                ['INDEXED', null],
                ['SOURCE_NOT_INDEXABLE', 'REPLACED'],
            ]);
            expect(await counts(older)).toEqual({ chunks: 0, embeddings: 0 });
        });

        it('another question keeps its own answer', async () => {
            const a = await accept(`Do you test restores? ${SUITE}`, 'Yes, each quarter.');
            const b = await accept(`Do you log access? ${SUITE}`, 'Yes.');
            expect((await drain()).map((r) => r.outcome)).toEqual(['INDEXED', 'INDEXED']);
            expect(Object.keys(await cite('QuestionnaireAnswerLibrary', [a, b])).sort()).toEqual([a, b].sort());

            // Newer answers to one question never crowd out the other's only one.
            const later = [];
            for (const text of ['Yes, for a year.', 'Yes, for two years.']) later.push(await accept(`Do you log access? ${SUITE}`, text));
            expect(Object.keys(await cite('QuestionnaireAnswerLibrary', [a, b, ...later])).sort()).toEqual([a, later[1]].sort());
        });
    });

    describe('4. the data-lifecycle purge', () => {
        it('purging a soft-deleted control removes its chunks and vectors, and leaves another control’s', async () => {
            const [gone, kept] = [await control('Incident'), await control('Asset')];
            await drain();
            const keptBefore = await counts(kept);
            await deleteControl(owner, gone);
            queued.length = 0; // the purge is under test, not the job the delete queued

            await purgeSoftDeletedOlderThan({ tenantId: T, now: new Date(Date.now() + 91 * 86_400_000) });
            expect(await prisma.control.count({ where: { id: gone } })).toBe(0);
            expect(await counts(gone)).toEqual({ chunks: 0, embeddings: 0 });
            expect(await counts(kept)).toEqual(keptBefore);
        });
    });
});

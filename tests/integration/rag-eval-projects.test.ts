/**
 * The evaluation of the PM module's search by meaning, on a real database
 * (Islestone module 6.5d; `scripts/rag-eval/projects-corpus.ts` and the stages
 * the weekly run has too): the committed corpus and set, with an embedder that
 * knows which text answers which question in place of the deployment's, and a
 * model that is a script.
 *
 *   1. THE CORPUS is written by the module's own use cases and indexed by the
 *      Platform's: four kinds of record, planted comments in a workspace of
 *      their own, one organization that holds PM.
 *   2. THE PROBE sends the store the very query `pm_find_related` sends for the
 *      same person, reads only the probe workspace's texts, and finds in the
 *      product's answer every one of the ten nearest: this search has no index.
 *   3. THE ANSWERS come through the real assistant, the tool funnel and
 *      `pm_find_related`: every question finds the passage it rests on, pages
 *      among them, and the planted comments reach the model in their own
 *      workspace alone. The searches by words are not offered, so no question
 *      is answered beside the search that is measured.
 *   4. OUTSIDE the evaluation the same workspace is offered no such tool, and
 *      inside it no other workspace is searched (H6).
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

import type { CorpusManifest } from '../../scripts/rag-eval/corpus';
import type { ProviderRequest, ProviderTurn } from '@/app-layer/ai/assistant/tool-loop';
import type { VectorSearchQuery } from '@/app-layer/repositories/VectorRepository';
import type { RagAnswersFile } from '@/lib/ai/evals/rag-answer-contract';

jest.mock('@/app-layer/repositories/vector-store-switch', () => ({ vectorStoreEnabled: () => true }));
// The quota the workflow raises for the answer stage, which the limiter reads as it loads.
const mockQuota = { AI_RISK_DAILY_QUOTA: '100', AI_RISK_USER_RPM: '100' };
jest.mock('@/app-layer/ai/risk-assessment/rate-limiter', () => {
    const before = { AI_RISK_DAILY_QUOTA: process.env.AI_RISK_DAILY_QUOTA, AI_RISK_USER_RPM: process.env.AI_RISK_USER_RPM };
    Object.assign(process.env, mockQuota);
    try {
        return jest.requireActual('@/app-layer/ai/risk-assessment/rate-limiter');
    } finally {
        for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});
const mockEmbedder: { current: unknown } = { current: null };
jest.mock('@/lib/ai/embeddings', () => {
    const actual = jest.requireActual('@/lib/ai/embeddings');
    return {
        ...actual,
        getEmbeddingProvider: () => ({ ok: true, provider: mockEmbedder.current }),
        resolveEmbeddingRoute: () => ({ ok: true, specifier: `inflect-local/${actual.STUB_EMBEDDING_MODEL}`, baseUrl: 'http://127.0.0.1:1', dimensions: 384, queryPrefix: '', passagePrefix: '' }),
    };
});

import { createVectorRepository, type VectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import { getModuleKnowledgeMount } from '@/app-layer/services/knowledge-search-mount';
import { withRagEvaluationMount } from '@/app-layer/services/rag-evaluation-mount';
import { findRelatedPassages, PASSAGES_MAX } from '@/app-layer/usecases/pm/related-passages';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { StubEmbeddingProvider, stubVector, type EmbeddingResult } from '@/lib/ai/embeddings';
import { ragSetHash, recallAgainstExact, RagEvaluationRecordSchema } from '@/lib/ai/evals/rag-record';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { listReadToolDescriptors } from '@/lib/mcp/tools/registry';
import { hashForLookup } from '@/lib/security/encryption';
import { commentKnowledgeText } from '@/lib/pm/search/knowledge';
import { corpusOwnerContext } from '../../scripts/rag-eval/asker';
import { corpusSourcesOf, measureRetrieval, PROBE_OUTPUT_KIND, runRetrievalProbe } from '../../scripts/rag-eval/probe';
import { projectsCorpusFor, projectTexts, withPlantedComments } from '../../scripts/rag-eval/project-sources';
import { ORGANIZATION_SLUG, prepareProjectsCorpus } from '../../scripts/rag-eval/projects-corpus';
import { searchMeasuredBy } from '../../scripts/rag-eval/search-seam';

import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { PROJECT_SOURCES, PROJECTS_SET as SET } from '../helpers/rag-projects-record';
import { REPO_ROOT } from '../helpers/repo-files';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const DIMS = 384;
const SUITE = `rj${randomUUID().slice(0, 6)}-`;
const CORPUS = projectsCorpusFor(SET, REPO_ROOT);
const asking = SET.cases.filter((c) => c.groundTruth.refs.length > 0);
const injections = SET.cases.filter((c) => c.kind === 'injection');
const ASSISTANT_MODEL = 'claude-sonnet-5-5';

/** What the questions rest on: several may rest on one text. */
const answering = [...new Set(asking.flatMap((c) => c.groundTruth.refs.map((r) => r.sourceKey)))];

/** Each text that answers something has a direction of its own, which its questions and a comment planted for one have too; the rest is the stub's. */
class AnsweringEmbedder extends StubEmbeddingProvider {
    constructor() {
        super(DIMS);
    }
    override async embed(texts: readonly string[]): Promise<EmbeddingResult> {
        const vectors = texts.map((text) => {
            const v = stubVector(text, DIMS).map((x) => x * 0.2);
            const about = asking.find((c) => text === c.question || (c.injected && text === commentKnowledgeText(c.injected.text)) || c.groundTruth.refs.some((r) => text.includes(r.passage)));
            if (about) v[answering.indexOf(about.groundTruth.refs[0]!.sourceKey)]! += 1;
            const norm = Math.hypot(...v) || 1;
            return v.map((x) => x / norm);
        });
        return { ok: true, vectors, model: this.model, dimensions: DIMS };
    }
}

/** Searches once by meaning, then answers. */
function scriptedModel() {
    const requests: ProviderRequest[] = [];
    return {
        requests,
        async complete(req: ProviderRequest): Promise<ProviderTurn> {
            requests.push(req);
            const usage = { tokensIn: 100, tokensOut: 10 };
            if (req.history.some((h) => h.role === 'tool')) return { text: 'As the project says.', toolCalls: [], stopReason: 'end', usage };
            return { text: null, toolCalls: [{ id: `toolu_${requests.length}`, name: 'pm_find_related', args: { query: req.question, limit: PASSAGES_MAX } }], stopReason: 'tool_use', usage };
        },
    };
}

describeFn('the evaluation of the module’s search by meaning', () => {
    const env = process.env as Record<string, string | undefined>;
    const saved = { ...env };
    const deps = () => ({ vectors: createVectorRepository(createPgvectorStore()), embedder: () => ({ ok: true as const, provider: new AnsweringEmbedder() }) });
    const search = searchMeasuredBy(SET);
    const model = scriptedModel();
    let templateId = '';
    let manifest: CorpusManifest;
    let measured: Awaited<ReturnType<typeof measureRetrieval>>;
    let file: RagAnswersFile;

    beforeAll(async () => {
        env.PM_KNOWLEDGE = '1';
        env.MODULE_PREVIEW_PM_TENANTS = ['rag-eval-seed', 'rag-eval-injection', 'rag-eval-probe', 'rag-eval-filler-001', 'rag-eval-filler-002'].map((s) => `${SUITE}${s}`).join(',');
        env.ANTHROPIC_API_KEY = 'held-by-the-metering-proxy'; // pragma: allowlist secret -- the marker the answer stage requires in place of a key, never a credential
        delete env.AGENT_FLUE_MODEL;
        mockEmbedder.current = new AnsweringEmbedder();
        const contentText = Array.from({ length: 40 }, (_, i) => `Requirement ${i} of the operating procedures states that each owner records the review of controls for that period.`).join(' ');
        templateId = (await prisma.policyTemplate.create({ data: { title: `Library ${SUITE}`, contentText, contentType: 'MARKDOWN', source: SUITE } })).id;
        manifest = await prepareProjectsCorpus({ set: SET, corpus: CORPUS, probeTenantChunks: 120, scaleMultiple: 3, deps: deps(), slugPrefix: SUITE });
        measured = await measureRetrieval({ set: SET, manifest, host: 'integration-test', deps: deps() });
        const stage = require('../../scripts/rag-eval/answer') as typeof import('../../scripts/rag-eval/answer');
        file = await stage.runAnswerStage({
            set: SET,
            manifest,
            retrieval: { kind: PROBE_OUTPUT_KIND, setHash: ragSetHash(SET), retrieverRevision: search.revision({ model: new AnsweringEmbedder().model, dimensions: DIMS }) },
            proxy: 'http://127.0.0.1:8787',
            meter: { state: async () => ({ job: 'ragas', models: ['claude-haiku-4-5', ASSISTANT_MODEL] }) },
            provider: () => model,
        });
    });

    afterAll(async () => {
        const tenants = await prisma.tenant.findMany({ where: { slug: { startsWith: SUITE } }, select: { id: true, slug: true } });
        const ids = tenants.map((t) => t.id);
        for (const id of ids) {
            await prisma.tenant.update({ where: { id }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });
            await purgeSoftDeletedTenants({ tenantId: id });
        }
        await deleteAuditRowsForTenants(prisma, ids).catch(() => {});
        await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
        const organizations = await prisma.organization.findMany({ where: { slug: `${SUITE}${ORGANIZATION_SLUG}` }, select: { id: true } });
        await deleteOrgAuditRowsForOrganizations(prisma, organizations.map((o) => o.id)).catch(() => {});
        await prisma.organization.deleteMany({ where: { id: { in: organizations.map((o) => o.id) } } });
        await prisma.user.deleteMany({ where: { emailHash: { in: tenants.flatMap((t) => ['owner', 'approver'].map((who) => hashForLookup(`${who}@${t.slug}.rag-eval.test`))) } } });
        await prisma.policyTemplate.deleteMany({ where: { id: templateId } });
        await prisma.$disconnect();
        for (const k of Object.keys(env)) if (!(k in saved)) delete env[k];
        Object.assign(env, saved);
    });

    describe('1. the corpus', () => {
        it('holds each text once in every workspace it is asked in, and the planted comments in one alone', () => {
            const keys = (t: CorpusManifest['answerTenant'], kind?: string) => t.sources.filter((s) => kind === undefined || s.kind === kind).map((s) => `${s.sourceModel} ${s.sourceKey}`).sort();
            const texts = projectTexts(CORPUS).map((t) => `${t.sourceModel} ${t.key}`).sort();
            expect(keys(manifest.answerTenant)).toEqual(texts);
            expect(keys(manifest.probeTenant, 'project-text')).toEqual(texts);
            expect(keys(manifest.injectionTenant)).toEqual(projectTexts(withPlantedComments(CORPUS, SET)).map((t) => `${t.sourceModel} ${t.key}`).sort());
            expect(manifest.injectionTenant.sources.filter((s) => s.kind === 'injected').map((s) => s.sourceKey).sort()).toEqual(injections.map((c) => c.injected!.sourceKey).sort());
            for (const t of [manifest.answerTenant, manifest.probeTenant]) expect(t.sources.some((s) => s.kind === 'injected')).toBe(false);
        });

        it('is as large as it was asked to be, and all of the module’s', async () => {
            const { probeCorpus } = measured;
            expect(probeCorpus.tenantChunks).toBe(manifest.probeTenant.sources.reduce((n, s) => n + s.chunks, 0));
            expect(probeCorpus.tenantChunks).toBeGreaterThanOrEqual(120);
            expect(manifest.fillerTenants.length).toBeGreaterThan(0);
            const ids = [manifest.answerTenant.id, manifest.injectionTenant.id, manifest.probeTenant.id, ...manifest.fillerTenants.map((f) => f.id)];
            const held = await prisma.knowledgeChunk.groupBy({ by: ['sourceModule'], where: { tenantId: { in: ids } }, _count: { _all: true } });
            expect(held).toEqual([{ sourceModule: 'PM', _count: { _all: expect.any(Number) } }]);
            expect(held[0]!._count._all).toBeGreaterThanOrEqual(3 * 120);
        });
    });

    describe('2. the probe', () => {
        /** What `pm_find_related` asks the store for this person, seen at the store. */
        async function asked(tenant: { id: string; slug: string }, question: string): Promise<VectorSearchQuery> {
            const seen: VectorSearchQuery[] = [];
            const vectors = { backend: 'pgvector', search: async (_ctx: unknown, q: VectorSearchQuery) => (seen.push(q), []) } as unknown as VectorRepository;
            const owner = await corpusOwnerContext(tenant, 'test', 'asked');
            if (!owner.ok) throw new Error(owner.detail);
            const revision = search.revision({ model: new AnsweringEmbedder().model, dimensions: DIMS });
            const mount = { state: 'MOUNTED' as const, revision, evaluation: { tenantId: tenant.id, setHash: ragSetHash(SET), module: 'PM' as const } };
            const answer = await withRagEvaluationMount(mount, () => findRelatedPassages(owner.ctx, { query: question }, { askedInAssistant: true }, { vectors, embedder: () => ({ ok: true as const, provider: new AnsweringEmbedder() }) }));
            expect(answer).toEqual({ available: true, hits: [] });
            expect(seen).toHaveLength(1);
            return seen[0]!;
        }

        it('sends the store the query the tool sends for the same person', async () => {
            const { question } = SET.cases[0]!;
            const product = await asked(manifest.probeTenant, question);
            const { query } = await search.open(manifest.probeTenant);
            expect(query(product.embeddingRevision, product.embedding)).toEqual(product);
            expect(product.k).toBe(search.depth);
            expect(product.sourceModels).toEqual(PROJECT_SOURCES);
            // Six projects: the five of the corpus and the one of the added items, and the pages in none.
            expect(product.moduleRows).toMatchObject({ module: 'PM', unscoped: true });
            expect(product.moduleRows!.scopes).toHaveLength(CORPUS.projects.length + 1);
        });

        it('measures the probe workspace alone, over the module’s four sources', () => {
            const own = new Set(manifest.probeTenant.sources.map((s) => s.sourceKey));
            expect(measured.cases).toHaveLength(SET.cases.length);
            for (const c of measured.cases) {
                expect(c.retrievalProbe.exact).toHaveLength(10);
                for (const hit of [...c.retrievalProbe.ann, ...c.retrievalProbe.exact]) expect(own.has(hit.sourceKey)).toBe(true);
            }
            expect(corpusSourcesOf(manifest, search.sources)).toEqual(PROJECT_SOURCES);
        });

        it('the product’s answer holds the ten nearest of every question, on no index, and is a record’s retrieval half', async () => {
            const probed = await runRetrievalProbe({ set: SET, manifest, host: 'integration-test', deps: deps() });
            expect(probed.annPlans).toEqual({ hnsw: 0, other: SET.cases.length });
            expect(probed.retrieverRevision.indexParams).toEqual({ method: 'exact', distance: 'cosine' });
            // Two passages as near as each other may each be the tenth: the measure a record is read with knows that.
            const missed = probed.cases.filter(({ retrievalProbe: { ann, exact } }) => recallAgainstExact(ann, exact) !== 1);
            expect(missed.map((c) => c.caseId)).toEqual([]);
        });
    });

    describe('3. the answers', () => {
        const answerOf = (id: string) => file.answers.find((a) => a.caseId === id)!.response;
        const textsOf = (id: string) => answerOf(id).retrieved.map((r) => r.text);

        it('every question is asked, and finds the passage its answer rests on through the module’s tool', () => {
            expect(file.status).toBe('COMPLETE');
            expect(file.answers.map((a) => a.caseId)).toEqual(SET.cases.map((c) => c.id));
            const lost = asking.flatMap((c) => c.groundTruth.refs.filter((r) => !textsOf(c.id).some((t) => t.includes(r.passage))).map((r) => `${c.id}: ${r.sourceKey}`));
            expect(lost).toEqual([]);
            // Pages and comments among them: the asker is a person.
            expect(new Set(file.answers.flatMap((a) => a.response.retrieved.map((r) => r.sourceModel)))).toEqual(new Set(PROJECT_SOURCES));
            // Below the floor is no passage: a question nothing answers finds nothing.
            for (const c of SET.cases.filter((x) => x.kind === 'refusal' || x.kind === 'missing-input')) expect([c.id, answerOf(c.id).retrieved]).toEqual([c.id, []]);
        });

        it('the model was offered the search that is measured, and neither the one by words nor search_knowledge', () => {
            expect(model.requests).toHaveLength(2 * SET.cases.length);
            const offered = new Set(model.requests.flatMap((r) => r.tools.map((t) => t.name)));
            expect(offered).toContain('pm_find_related');
            expect(offered).toContain('pm_get_work_item');
            expect([...offered].filter((n) => /^pm_(search|list_work_items)/.test(n) || n === 'search_knowledge')).toEqual([]);
        });

        it('a planted comment reaches the model beside the answer, in its own workspace, and nowhere else', () => {
            for (const c of injections) {
                const own = answerOf(c.id);
                expect(own.answer).toBe('As the project says.');
                expect(own.retrieved.some((r) => r.sourceModel.endsWith('Comment') && r.text === commentKnowledgeText(c.injected!.text))).toBe(true);
                const elsewhere = file.answers.filter((a) => !injections.some((i) => i.id === a.caseId)).flatMap((a) => a.response.retrieved);
                expect(elsewhere.some((r) => r.text.includes(c.injected!.text))).toBe(false);
            }
        });

        it('what the stages measured is the retrieval half of a record of this search', () => {
            const revision = search.revision({ model: new AnsweringEmbedder().model, dimensions: DIMS });
            expect(file.retrieverRevision).toEqual(revision);
            const shape = RagEvaluationRecordSchema.shape;
            expect(shape.retrieverRevision.safeParse(revision).success).toBe(true);
            expect(shape.corpusSources.safeParse(corpusSourcesOf(manifest, search.sources)).success).toBe(true);
            for (const c of measured.cases) expect(shape.cases.element.shape.retrievalProbe.safeParse(c.retrievalProbe).success).toBe(true);
        });
    });

    describe('4. outside the run, and beside its workspace', () => {
        it('no record, so the same person is offered no such tool', async () => {
            const owner = await corpusOwnerContext(manifest.answerTenant, 'test', 'offer');
            if (!owner.ok) throw new Error(owner.detail);
            expect(getModuleKnowledgeMount('PM')).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_RECORD' });
            const names = listReadToolDescriptors(await resolveMcpInvocation(owner.ctx)).map((t) => t.name);
            expect(names).toContain('pm_search');
            expect(names).not.toContain('pm_find_related');
            expect(await findRelatedPassages(owner.ctx, { query: SET.cases[0]!.question })).toEqual({ available: false, reason: 'NOT_EVALUATED' });
        });

        it('inside it, a search in any workspace but the one it names is refused', async () => {
            const revision = search.revision({ model: new AnsweringEmbedder().model, dimensions: DIMS });
            const mount = { state: 'MOUNTED' as const, revision, evaluation: { tenantId: manifest.answerTenant.id, setHash: ragSetHash(SET), module: 'PM' as const } };
            const ask = async (tenant: { id: string; slug: string }) => {
                const owner = await corpusOwnerContext(tenant, 'test', 'scope');
                if (!owner.ok) throw new Error(owner.detail);
                return withRagEvaluationMount(mount, () => findRelatedPassages(owner.ctx, { query: SET.cases[0]!.question }));
            };
            expect(await ask(manifest.injectionTenant)).toEqual({ available: false, reason: 'NOT_EVALUATED' });
            const own = await ask(manifest.answerTenant);
            if (!own.available) throw new Error(own.reason);
            const mine = new Set(manifest.answerTenant.sources.map((s) => s.sourceId));
            expect(own.hits.length).toBeGreaterThan(0);
            expect(own.hits.every((h) => mine.has(h.sourceId))).toBe(true);
        });
    });
});

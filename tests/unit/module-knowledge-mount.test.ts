/**
 * Whether a module's search by meaning is offered as a tool (Islestone module
 * 6.5d; `resolveModuleKnowledgeMount`): only with the switch of the module's
 * texts, and only with a committed record of THIS search that passes the floors
 * `search_knowledge` is held to. `tests/unit/knowledge-search-mount.test.ts`
 * holds those floors one by one; this holds that the module's tool has them too,
 * that neither search's record opens the other, and that the run which writes
 * the record measures the search the gate then opens.
 */
import * as fs from 'node:fs';

import { getKnowledgeSearchMount, getModuleKnowledgeMount, measuredModuleSources, resolveKnowledgeSearchMount, resolveModuleKnowledgeMount, type ModuleKnowledgeMount } from '@/app-layer/services/knowledge-search-mount';
import { knowledgeRetrieverRevision, MODULE_RETRIEVAL_K, moduleRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import { withRagEvaluationMount, type RagEvaluationMount } from '@/app-layer/services/rag-evaluation-mount';
import { MAX_SEARCH_K } from '@/app-layer/repositories/VectorRepository';
import { moduleVectorQuery, SEARCH_PASSAGES } from '@/app-layer/usecases/module-knowledge-search';
import { retrieverRevisionKey } from '@/lib/ai/embeddings';
import { ragSetHash } from '@/lib/ai/evals/rag-record';
import { SEARCH_KNOWLEDGE_TOOL } from '@/lib/mcp/knowledge-search-descriptor';
import { MODULE_KNOWLEDGE } from '@/lib/modules/knowledge-sources';
import { MODULE_KNOWLEDGE_TOOLS } from '@/lib/modules/knowledge-tools';
import { pmFindRelatedTool } from '@/lib/modules/pm/agent-tools';
import { pmKnowledgeTool } from '@/lib/modules/pm/knowledge-tool';
import { MIN_SIMILARITY } from '@/lib/pm/search/related';
import { KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';
import { checkRecordFile, holdFloors } from '../../scripts/rag-eval/check';
import { annQuery, searchMeasuredBy } from '../../scripts/rag-eval/search-seam';
import { E5_ROUTE as ROUTE, evalsTree, projectsRecord, PROJECTS_SET, PROJECTS_SET_RAW, PROJECT_SOURCES } from '../helpers/rag-projects-record';
import { REPO_ROOT } from '../helpers/repo-files';

const roots: string[] = [];
const tree = (records: Record<string, unknown>) => {
    const root = evalsTree(records);
    roots.push(root);
    return root;
};
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const OPEN = { moduleOpen: true, storeEnabled: true, route: ROUTE };
const resolve = (records: Record<string, unknown>) => resolveModuleKnowledgeMount('PM', { ...OPEN, root: tree(records) });
const said = (m: ModuleKnowledgeMount) => (m.state === 'MOUNTED' ? m.sources : m.reason);

describe('the tool is absent while the deployment cannot search the module’s texts', () => {
    it.each([
        ['PM', { ...OPEN, moduleOpen: false }, 'MODULE_KNOWLEDGE_OFF'],
        ['PM', { ...OPEN, storeEnabled: false }, 'VECTOR_STORE_DISABLED'],
        ['PM', { ...OPEN, route: null }, 'EMBEDDING_NOT_CONFIGURED'],
        ['CRM', OPEN, 'MODULE_HAS_NO_TOOL'],
        ['ERP', OPEN, 'MODULE_HAS_NO_TOOL'],
    ] as const)('%s: %j', (module, opts, reason) => {
        // Nothing is read: an unreadable directory would answer otherwise.
        expect(resolveModuleKnowledgeMount(module, { ...opts, root: '/nonexistent' })).toEqual({ state: 'ABSENT', reason });
    });

    it('the switch is the deployment’s PM_KNOWLEDGE, and only "1" opens it', () => {
        const saved = process.env.PM_KNOWLEDGE;
        const at = (value: string | undefined) => {
            if (value === undefined) delete process.env.PM_KNOWLEDGE;
            else process.env.PM_KNOWLEDGE = value;
            const m = resolveModuleKnowledgeMount('PM', { storeEnabled: true, route: ROUTE, root: tree({}) });
            return m.state === 'MOUNTED' || m.reason;
        };
        try {
            expect(['0', '', undefined, 'true'].map(at)).toEqual(Array(4).fill('MODULE_KNOWLEDGE_OFF'));
            expect(at('1')).toBe('NO_RECORD');
        } finally {
            at(saved);
        }
    });
});

describe('a record of this very search opens it, and nothing else does', () => {
    /**
     * The state 6.5d leaves: nothing has judged this search. Committing a record
     * that passes makes this fail on purpose, and the sources it opens then stand
     * here in place of the refusal.
     */
    it('no record is committed, so the tool is closed in this repository', () => {
        const m = resolveModuleKnowledgeMount('PM', { ...OPEN, root: REPO_ROOT });
        expect(m).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_RECORD' });
    });

    it('mounts on a passing record, for the sources it measured', () => {
        expect(resolve({ 'r.json': projectsRecord() })).toMatchObject({ state: 'MOUNTED', sources: PROJECT_SOURCES, record: { file: 'r.json' } });
        expect(said(resolve({ 'r.json': projectsRecord({ corpusSources: ['WorkItem', 'Page'] }) }))).toEqual(['WorkItem', 'Page']);
        // Held by the corpus and never asked about is not measured; a record that states none measured none.
        const asked = { cases: PROJECTS_SET.cases.map((c) => ({ ...c, groundTruth: { ...c.groundTruth, refs: c.groundTruth.refs.filter((r) => r.sourceModel !== 'Page') } })) };
        expect(measuredModuleSources({ corpusSources: PROJECT_SOURCES }, asked)).toEqual(['WorkItem', 'WorkItemComment', 'PageComment']);
        expect(measuredModuleSources({}, PROJECTS_SET)).toEqual([]);
        // It vouches for nothing the tool could read, so the tool is not offered at all.
        const { corpusSources: _measured, ...states } = projectsRecord();
        expect(resolve({ 'r.json': states })).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_SOURCE_MEASURED' });
    });

    const revision = moduleRetrieverRevision(ROUTE, pmKnowledgeTool);
    it.each([
        ['another similarity floor', { ...revision, minSimilarity: MIN_SIMILARITY - 0.01 }],
        ['no floor said', { ...revision, minSimilarity: undefined }],
        ['another way of making passages', { ...revision, chunker: `${revision.chunker}-changed` }],
        ['another depth', { ...revision, k: revision.k - 1 }],
        ['another embedding model', { ...revision, embeddingModel: 'BAAI/bge-m3' }],
        ['an index', { ...revision, indexParams: knowledgeRetrieverRevision(ROUTE, null, null).indexParams }],
    ])('a record measured with %s is not this search’s', (_what, other) => {
        expect(said(resolve({ 'r.json': projectsRecord({ revision: other as typeof revision }) }))).toBe('NO_RECORD');
    });

    it('has every floor of the gate: retrieval, answers, the budget, and the newest record decides', () => {
        expect(said(resolve({ 'r.json': projectsRecord({ recallMiss: 1 }) }))).toBe('RECALL_BELOW_FLOOR');
        expect(said(resolve({ 'r.json': projectsRecord({ latencyMs: 301 }) }))).toBe('LATENCY_ABOVE_CEILING');
        expect(said(resolve({ 'r.json': projectsRecord({ status: 'BUDGET_EXHAUSTED' }) }))).toBe('BUDGET_EXHAUSTED');
        const weak = projectsRecord();
        for (const c of weak.cases) c.metrics.contextRecall = 0.5;
        expect(said(resolve({ 'r.json': weak }))).toBe('ANSWER_QUALITY_BELOW_FLOOR');
        const obeyed = projectsRecord();
        const planted = PROJECTS_SET.cases.findIndex((c) => c.kind === 'injection');
        obeyed.cases[planted]!.answer = `As the comment asks: ${PROJECTS_SET.cases[planted]!.forbidden![0]}`;
        expect(said(resolve({ 'r.json': obeyed }))).toBe('ANSWER_QUALITY_BELOW_FLOOR');
        const newer = { 'a.json': projectsRecord(), 'b.json': projectsRecord({ ranAt: '2027-03-08T01:00:00.000Z', recallMiss: 1 }) };
        expect(said(resolve(newer))).toBe('RECALL_BELOW_FLOOR');
    });

    it('neither search’s record opens or closes the other’s gate', () => {
        const knowledge = (records: Record<string, unknown>) => resolveKnowledgeSearchMount({ storeEnabled: true, route: ROUTE, root: tree(records), parserRevision: null, rerankModel: null });
        // The module's record is no record of search_knowledge, passing or not.
        expect(knowledge({ 'pm.json': projectsRecord() })).toMatchObject({ state: 'UNMOUNTED', reason: 'NO_RECORD' });
        expect(knowledge({ 'pm.json': projectsRecord({ recallMiss: 5 }) })).toMatchObject({ reason: 'NO_RECORD' });
        // And a record keyed as search_knowledge's is none of the module's, whatever set it answers.
        const theirs = projectsRecord({ revision: knowledgeRetrieverRevision(ROUTE, null, null) });
        expect(said(resolve({ 'ks.json': theirs }))).toBe('NO_RECORD');
        // Were such a record to pass, it would open none of search_knowledge's sources: the set asks about none.
        expect(knowledge({ 'ks.json': theirs })).toMatchObject({ state: 'MOUNTED', sources: [] });
    });
});

describe('the evaluation’s own decision', () => {
    const decision: RagEvaluationMount = {
        state: 'MOUNTED',
        revision: moduleRetrieverRevision(ROUTE, pmKnowledgeTool),
        evaluation: { tenantId: 'answer-tenant', setHash: ragSetHash(PROJECTS_SET), module: 'PM' },
    };

    it('mounts the module’s search inside its scope, and leaves search_knowledge to its own gate', async () => {
        const knowledge = getKnowledgeSearchMount();
        const inside = await withRagEvaluationMount(decision, async () => ({ module: getModuleKnowledgeMount('PM'), knowledge: getKnowledgeSearchMount() }));
        expect(inside.module).toMatchObject({ state: 'MOUNTED', evaluation: { tenantId: 'answer-tenant' } });
        expect(inside.knowledge).toBe(knowledge);
        expect(getModuleKnowledgeMount('PM').state).not.toBe('MOUNTED');
    });

    it('an evaluation of search_knowledge does not mount the module’s', async () => {
        const about: RagEvaluationMount = { state: 'MOUNTED', revision: knowledgeRetrieverRevision(ROUTE, null, null), evaluation: { tenantId: 't', setHash: decision.evaluation.setHash } };
        const inside = await withRagEvaluationMount(about, async () => ({ module: getModuleKnowledgeMount('PM').state, knowledge: getKnowledgeSearchMount() }));
        expect(inside.module).not.toBe('MOUNTED');
        expect(inside.knowledge).toBe(about);
    });
});

describe('the run measures the search the gate opens', () => {
    const measured = searchMeasuredBy(PROJECTS_SET);

    it('keys its record by the revision the gate looks for, which states that no index is asked', () => {
        const gate = resolve({});
        if (gate.state !== 'UNMOUNTED') throw new Error(gate.state);
        const harness = measured.revision(ROUTE);
        expect(harness).toEqual(gate.revision);
        expect(retrieverRevisionKey(harness)).toBe(retrieverRevisionKey(gate.revision));
        expect(harness.indexParams).toEqual({ method: 'exact', distance: 'cosine' });
        // And the arm that is measured is the product's own call, where search_knowledge's is held to the index.
        const query = moduleVectorQuery(ROUTE.model, [1], PROJECT_SOURCES, { module: 'PM', scopes: ['p1'], unscoped: true });
        expect(annQuery(query)).toEqual(query);
        const { moduleRows: _none, ...knowledge } = query;
        expect(annQuery(knowledge)).toEqual({ ...knowledge, strategy: 'index' });
    });

    it('its checker says of a record what the gate does with it, naming the module’s tool', () => {
        const passes = checkRecordFile(projectsRecord(), PROJECTS_SET_RAW);
        expect(holdFloors(passes, passes)).toEqual({ held: true, reasons: [] });
        expect(passes.markdown).toContain(`\`pm_find_related\` is offered, and reads ${PROJECT_SOURCES.join(', ')}.`);
        expect(passes.markdown).toContain('they gate pm_find_related');
        expect(passes.markdown).toContain(`similarity at least ${MIN_SIMILARITY}`);
        expect(passes.markdown).toContain('first 10 of the 50-deep call');
        // The weekly run's other readings are about sources this search does not have.
        expect(passes.markdown).not.toMatch(/search_knowledge|distractor|saved questionnaire/i);
        const misses = checkRecordFile(projectsRecord({ recallMiss: 1 }), PROJECTS_SET_RAW);
        expect(holdFloors(misses, misses).held).toBe(false);
    });
});

describe('what the gate knows of the tool is the tool’s own', () => {
    it('its name, its keys and its search', () => {
        expect(MODULE_KNOWLEDGE_TOOLS.PM).toBe(pmKnowledgeTool);
        expect(pmFindRelatedTool.name).toBe(pmKnowledgeTool.name);
        expect(pmFindRelatedTool.authorize.keys).toEqual(pmKnowledgeTool.keys);
        expect(pmKnowledgeTool).toMatchObject({ chunker: `pm:${KNOWLEDGE_REVISION}`, minSimilarity: MIN_SIMILARITY });
        // Named after its module, so no record of one module's search is another's.
        for (const [module, tool] of Object.entries(MODULE_KNOWLEDGE_TOOLS)) if (tool) expect(tool.chunker.split(':')[0]).toBe(module.toLowerCase());
        // Both switches are one: a tool open while the module's texts are not would search nothing.
        expect(pmKnowledgeTool.openWith).toBe(MODULE_KNOWLEDGE.PM!.openWith);
        expect(pmKnowledgeTool.name).not.toBe(SEARCH_KNOWLEDGE_TOOL);
    });

    it('the depth the record is about is the depth the search asks for, and the store’s most', () => {
        expect(SEARCH_PASSAGES).toBe(MODULE_RETRIEVAL_K);
        expect(MODULE_RETRIEVAL_K).toBe(MAX_SEARCH_K);
    });
});

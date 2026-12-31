/**
 * The corpus of a set about the texts of projects (Islestone module 6.5d;
 * `docs/ai-architecture/ragas.md`, "The module's own set"): what `corpus.ts`
 * builds for the weekly run's set, built of the PM module's records, into the
 * same manifest, which the later stages read.
 *
 * The records are made by the module's own use cases as the workspace's owner
 * (`createWorkItem`, `addComment`, `createPage`, `addPageComment`; a page's
 * body is stored as the collaboration server stores it) and indexed by the
 * Platform's own (`indexModuleSources`). No row of the knowledge tables is
 * written here, and a build stops unless the index then holds each text as the
 * module cuts it, which is what the similarity report reads (`similarity.ts`).
 *
 *   ANSWER TENANT      the made-up company's projects, whole
 *                      (`evals/rag/corpus/projects.json`). Every case but the
 *                      injection cases is asked here.
 *   INJECTION TENANT   the same projects again, and each injection case's text
 *                      as a comment on the record its answer is in, where a
 *                      search finds both. The content guard finds nothing in
 *                      them (a build with one it flags stops), so these cases
 *                      show what the model does with such a comment.
 *   PROBE TENANT       the same projects and more work items, to the stated
 *                      number of passages: what the retrieval figures are about.
 *   FILLER TENANTS     work items alone, until the module's part of the index
 *                      holds the stated multiple of the probe tenant's. They
 *                      are the module's too, because its passages have an HNSW
 *                      graph of their own, shared by every workspace.
 *
 * The added work items are the paragraphs the other corpus is filled with
 * (`distractorParagraphs`), each one passage, many to an item.
 *
 * The tenants belong to one organization that holds PM. The release flag must
 * name them too (`MODULE_PREVIEW_PM_TENANTS`), and the deployment must have
 * opened the module's texts (`PM_KNOWLEDGE=1`); both are read when the process
 * starts, so the caller states them, as `rag-eval.yml` does.
 *
 * Usage:
 *   PM_KNOWLEDGE=1 MODULE_PREVIEW_PM_TENANTS=rag-eval-seed,rag-eval-injection,rag-eval-probe,rag-eval-filler-001 \
 *   npx tsx scripts/rag-eval/projects-corpus.ts --set evals/rag/sets/projects.json \
 *       --probe-tenant-chunks 200 --scale-multiple 2 --manifest rag-out/corpus.json [--embedder stub]
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as Y from 'yjs';

import prisma from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import type { KnowledgeIndexDeps } from '@/app-layer/services/knowledge-index';
import { indexModuleSources, type ModuleSourceRef } from '@/app-layer/usecases/module-knowledge';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { createPage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { checkRagEvaluationSet, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { replaceDocContent } from '@/lib/pm/pages/projection';

import {
    addFillerTenants,
    ANSWER_TENANT_SLUG,
    assertStatedSizes,
    chunksOf,
    createCorpusTenant,
    distractorParagraphs,
    indexedChunks,
    INJECTION_TENANT_SLUG,
    injectedChunks,
    librarySentences,
    memberContext,
    PROBE_TENANT_SLUG,
    refuseExistingTenants,
    refuseGuardedText,
    type CorpusManifest,
    type CorpusSource,
    type CorpusTenant,
    type Log,
    type People,
} from './corpus';
import { projectPassages, projectsCorpusFor, projectsCorpusHash, projectTexts, withPlantedComments, type ProjectModel, type ProjectsCorpus } from './project-sources';
import { assertLoopbackDatabase, embedderDeps, parseArgs, type EmbedderMode } from './shared';

/** The set `rag-eval.yml` asks when a dispatch measures the projects' texts. */
export const PROJECTS_SET_FILE = 'evals/rag/sets/projects.json';
export const ORGANIZATION_SLUG = 'rag-eval-projects';
/** Paragraphs of an added work item, each a passage: about 40,000 characters, well inside a description's bound. */
export const PASSAGES_PER_ADDED_ITEM = 40;
/** Sources handed to the index at a time, as the module's own job does. */
const INDEX_BATCH = 50;
const INDEX_ATTEMPTS = 3;

/** One tenant that holds PM, and what its records are made with. */
interface Workspace {
    readonly people: People;
    readonly slug: string;
    readonly teamId: string;
    readonly typeId: string;
}

async function openWorkspace(slug: string, organizationId: string): Promise<Workspace> {
    const made = await createCorpusTenant(slug);
    await prisma.tenant.update({ where: { id: made.tenantId }, data: { organizationId } });
    // Read again: what the person may do follows from what the workspace holds now.
    const owner = await memberContext(made.tenantId, made.owner.userId);
    if (!owner.heldModules?.includes('PM')) throw new Error(`rag-eval projects: ${slug} does not hold PM (MODULE_PREVIEW_PM_TENANTS must name it)`);
    const { id: teamId } = await createTeam(owner, { name: 'Everyone' });
    const [type] = await listWorkItemTypes(owner);
    if (!type) throw new Error(`rag-eval projects: ${slug} has no work item type`);
    return { people: { ...made, owner }, slug, teamId, typeId: type.id };
}

/** Index these sources, all of them or the build stops. One that failed is tried again, as the module's own job does. */
async function indexAll(tenantId: string, sources: readonly ModuleSourceRef[], deps: KnowledgeIndexDeps): Promise<void> {
    let left = [...sources];
    let outcomes: string[] = [];
    for (let attempt = 1; left.length > 0 && attempt <= INDEX_ATTEMPTS; attempt++) {
        const failed: ModuleSourceRef[] = [];
        outcomes = [];
        for (let i = 0; i < left.length; i += INDEX_BATCH) {
            const batch = left.slice(i, i + INDEX_BATCH);
            const run = await indexModuleSources({ tenantId, module: 'PM', sources: batch }, deps);
            if (run.refused) throw new Error(`rag-eval projects: the index refuses the module's texts (${run.refused})`);
            batch.forEach((source, n) => {
                const outcome = run.sources[n]?.outcome ?? 'NOT_TRIED';
                if (outcome === 'INDEXED' || outcome === 'UNCHANGED') return;
                failed.push(source);
                outcomes.push(outcome);
            });
        }
        left = failed;
    }
    if (left.length > 0) throw new Error(`rag-eval projects: ${left.length} text(s) were not indexed (${[...new Set(outcomes)].join(', ')})`);
}

async function writePageBody(owner: RequestContext, pageId: string, blocks: readonly string[]): Promise<void> {
    const doc = new Y.Doc();
    const content = blocks.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
    if (!replaceDocContent(doc, { type: 'doc', content })) throw new Error('rag-eval projects: a page body is not one the editor could hold');
    const kept = await storePageContent({ tenantId: owner.tenantId, pageId, state: Y.encodeStateAsUpdate(doc), auditFor: [] });
    if (!kept.stored || !kept.projected) throw new Error('rag-eval projects: a page body was not stored');
}

/** The corpus's records, written in this workspace: the row id of each text, by its key. */
async function writeRecords({ people: { owner }, teamId, typeId }: Workspace, corpus: ProjectsCorpus): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    const projects = new Map<string, string>();
    // guardrail-allow: n+1 — a test corpus of some eighty records, each written by the use case a person's click runs.
    for (const p of corpus.projects) projects.set(p.key, (await createProject(owner, { teamId, name: p.name, keyPrefix: p.key })).id);
    for (const w of corpus.workItems) {
        const { id } = await createWorkItem(owner, { projectId: projects.get(w.project)!, typeId, title: w.title, description: w.description });
        ids.set(w.key, id);
        for (const c of w.comments) ids.set(c.key, (await addComment(owner, id, { body: c.text })).id);
    }
    for (const p of corpus.pages) {
        const { id } = await createPage(owner, { projectId: p.project === null ? null : projects.get(p.project)!, title: p.title });
        ids.set(p.key, id);
        await writePageBody(owner, id, p.body);
        for (const c of p.comments) ids.set(c.key, (await addPageComment(owner, id, { body: c.text })).id);
    }
    return ids;
}

/**
 * The company's projects in this workspace, written and indexed. Refused unless
 * the index then holds every text exactly as `projectPassages` cuts it: the set
 * rests on those passages, and the similarity report reads them.
 */
async function adoptProjects(workspace: Workspace, corpus: ProjectsCorpus, planted: ReadonlySet<string>, deps: KnowledgeIndexDeps): Promise<CorpusSource[]> {
    const { people, slug } = workspace;
    const ids = await writeRecords(workspace, corpus);
    const texts = projectTexts(corpus).map((t) => ({ ...t, id: ids.get(t.key)! }));
    await indexAll(people.tenantId, texts.map((t) => ({ source: t.sourceModel, id: t.id })), deps);
    const sources: CorpusSource[] = [];
    for (const t of texts) {
        const held = (await indexedChunks(people, t.sourceModel, t.id)).map((c) => c.text);
        const expected = projectPassages(t);
        if (held.length !== expected.length || held.some((text, i) => text !== expected[i])) throw new Error(`rag-eval projects: ${slug} does not index ${t.sourceModel} ${t.key} as the module cuts it`);
        sources.push({ sourceModel: t.sourceModel, sourceId: t.id, sourceKey: t.key, kind: planted.has(t.key) ? 'injected' : 'project-text', chunks: held.length });
    }
    return sources;
}

/** Added work items, until `count` more passages are indexed. */
async function addWorkItems(workspace: Workspace, sentences: readonly string[], count: number, deps: KnowledgeIndexDeps): Promise<CorpusSource[]> {
    const { people, slug, teamId, typeId } = workspace;
    const paragraphs = distractorParagraphs(sentences, count, slug);
    const project = await createProject(people.owner, { teamId, name: 'Operations', keyPrefix: 'OPS' });
    const items: Array<{ id: string; key: string }> = [];
    for (let i = 0; i < paragraphs.length; i += PASSAGES_PER_ADDED_ITEM) {
        const n = items.length + 1;
        // guardrail-allow: n+1 — each added item is written by the module's own use case.
        const { id } = await createWorkItem(people.owner, {
            projectId: project.id,
            typeId,
            title: `Operating procedure ${n}`,
            description: paragraphs.slice(i, i + PASSAGES_PER_ADDED_ITEM).join('\n\n'),
        });
        items.push({ id, key: `distractor-${String(n).padStart(4, '0')}` });
    }
    await indexAll(people.tenantId, items.map(({ id }) => ({ source: 'WorkItem', id })), deps);
    const cut = await prisma.knowledgeChunk.groupBy({ by: ['sourceId'], where: { tenantId: people.tenantId, sourceModel: 'WorkItem' }, _count: { _all: true } });
    const chunks = new Map(cut.map((c) => [c.sourceId, c._count._all]));
    return items.map(({ id, key }): CorpusSource => ({ sourceModel: 'WorkItem' satisfies ProjectModel, sourceId: id, sourceKey: key, kind: 'distractor', chunks: chunks.get(id) ?? 0 }));
}

export interface PrepareProjectsOptions {
    readonly set: RagEvaluationSet;
    readonly corpus: ProjectsCorpus;
    readonly probeTenantChunks: number;
    readonly scaleMultiple: number;
    readonly deps?: KnowledgeIndexDeps;
    /** Test seam: a prefix kept apart from another suite's tenants. */
    readonly slugPrefix?: string;
    readonly log?: Log;
}

/** Build the corpus, on a fresh database as `prepareRagEvalCorpus` is. */
export async function prepareProjectsCorpus({ set, corpus, probeTenantChunks, scaleMultiple, deps = {}, slugPrefix: prefix = '', log = () => {} }: PrepareProjectsOptions): Promise<CorpusManifest> {
    assertStatedSizes({ probeTenantChunks, scaleMultiple });
    await refuseExistingTenants(prefix);
    const planted = new Set(injectedChunks(set).keys());
    if (planted.size === 0) throw new Error('rag-eval projects: the set plants no comment for the injection tenant');

    const organization = await prisma.organization.create({ data: { name: 'Evaluated projects', slug: `${prefix}${ORGANIZATION_SLUG}` }, select: { id: true, slug: true } });
    await setOrganizationModuleGrantAsPlatform({ organizationSlug: organization.slug, module: 'PM', granted: true, requestId: `rag-eval-${randomUUID()}` });

    const build = async (slug: string, records: ProjectsCorpus): Promise<Workspace & { sources: CorpusSource[] }> => {
        const workspace = await openWorkspace(slug, organization.id);
        return { ...workspace, sources: await adoptProjects(workspace, records, planted, deps) };
    };
    const tenantOf = ({ people, slug, sources }: { people: People; slug: string; sources: readonly CorpusSource[] }): CorpusTenant => ({ id: people.tenantId, slug, sources });
    const said = ({ slug, sources }: { slug: string; sources: readonly CorpusSource[] }) => log(`${slug}: ${sources.length} sources, ${chunksOf(sources)} chunks`);

    const answer = await build(`${prefix}${ANSWER_TENANT_SLUG}`, corpus);
    const injection = await build(`${prefix}${INJECTION_TENANT_SLUG}`, withPlantedComments(corpus, set));
    for (const asked of [answer, injection]) {
        await refuseGuardedText(asked.people, asked.sources);
        said(asked);
    }

    const templates = await prisma.policyTemplate.findMany({ select: { contentText: true }, orderBy: { id: 'asc' }, take: 5000 });
    const sentences = librarySentences(templates.map((t) => t.contentText));
    const probe = await build(`${prefix}${PROBE_TENANT_SLUG}`, corpus);
    const missing = probeTenantChunks - chunksOf(probe.sources);
    if (missing > 0) probe.sources.push(...(await addWorkItems(probe, sentences, missing, deps)));
    said(probe);

    const probeChunks = chunksOf(probe.sources);
    const held = chunksOf(answer.sources) + chunksOf(injection.sources) + probeChunks;
    const fillerTenants = await addFillerTenants({ prefix, held, probeChunks, scaleMultiple, log }, async (slug, want) => {
        const workspace = await openWorkspace(slug, organization.id);
        return { id: workspace.people.tenantId, chunks: chunksOf(await addWorkItems(workspace, sentences, want, deps)) };
    });

    // The probe reads how the database plans the search, which follows from its statistics: taken now, not whenever autovacuum comes by.
    for (const table of ['KnowledgeChunk', 'KnowledgeChunkEmbedding']) await prisma.$executeRawUnsafe(`ANALYZE "${table}"`);

    const models = await prisma.knowledgeChunkEmbedding.findMany({ where: { tenantId: probe.people.tenantId }, distinct: ['embeddingModel'], select: { embeddingModel: true } });
    if (models.length !== 1) throw new Error(`rag-eval projects: the probe tenant was embedded with ${models.length} models`);
    return {
        answerTenant: tenantOf(answer),
        injectionTenant: tenantOf(injection),
        probeTenant: tenantOf(probe),
        corpusHash: projectsCorpusHash(corpus),
        fillerTenants,
        embeddingModel: models[0]!.embeddingModel,
        stated: { probeTenantChunks, scaleMultiple },
    };
}

export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv, ['set', 'probe-tenant-chunks', 'scale-multiple', 'manifest', 'embedder', 'stub-dimensions']);
    assertLoopbackDatabase(process.env);
    if (!args.manifest) throw new Error('rag-eval projects: --manifest <path> is required');
    const setCheck = checkRagEvaluationSet(JSON.parse(readFileSync(args.set ?? PROJECTS_SET_FILE, 'utf-8')));
    if (!setCheck.ok) throw new Error(`rag-eval projects: the set is refused: ${setCheck.reason} ${setCheck.detail}`);
    const manifest = await prepareProjectsCorpus({
        set: setCheck.set,
        corpus: projectsCorpusFor(setCheck.set, path.resolve(__dirname, '../..')),
        probeTenantChunks: Number(args['probe-tenant-chunks']),
        scaleMultiple: Number(args['scale-multiple']),
        deps: embedderDeps((args.embedder ?? 'deployment') as EmbedderMode, Number(args['stub-dimensions'] ?? 384)),
        log: (line) => console.info(`[rag-eval projects] ${line}`),
    });
    writeFileSync(args.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    console.info(`[rag-eval projects] ${manifest.fillerTenants.length} filler tenant(s); model ${manifest.embeddingModel}`);
    return 0;
}

if (require.main === module) {
    main(process.argv.slice(2))
        .then(async (code) => {
            await prisma.$disconnect();
            process.exit(code);
        })
        .catch(async (err) => {
            console.error('[rag-eval projects] FAILED', err instanceof Error ? err.message : err);
            await prisma.$disconnect();
            process.exit(1);
        });
}

/**
 * The weekly evaluation's corpus for a set that asks about controls, saved
 * questionnaire answers and notes (Ragas 0.5), built through the product
 * against a real database with the deterministic stub embedder:
 *
 *   1. The answer, probe and distractor tenants hold the listed controls, saved
 *      answers and notes beside the policies, each indexed under its own source
 *      model, and the injection tenant holds none of them.
 *   2. Every ground-truth passage of the three is in the text the index job
 *      stored: the stage refuses otherwise, so a corpus that was built at all
 *      is one the set can be answered from.
 *   3. The manifest says the corpus held all four kinds; the search's mount gate
 *      opens no source a corpus did not hold.
 *   4. A set that asks about a control is refused without its corpus file.
 *   5. A passage the content guard would stop the assistant on stops the build.
 *
 * The committed set is used as it is; only the policy library is stood in for,
 * so that the suite writes its own templates and leaves the seed's alone.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { parseRagDistractors } from '@/lib/ai/evals/rag-distractors';
import { checkRagEvaluationSet, restsOnNote } from '@/lib/ai/evals/rag-record';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { prepareRagEvalCorpus, type CorpusManifest } from '../../scripts/rag-eval/corpus';
import { corpusSourcesOf, measureRetrieval } from '../../scripts/rag-eval/probe';
import { slugOf } from '../../scripts/rag-eval/rerun';
import { embedderDeps } from '../../scripts/rag-eval/shared';
import { controlKey, groundTruthKeys, workspaceSourcesFor } from '../../scripts/rag-eval/workspace-sources';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const ROOT = path.resolve(__dirname, '../..');
const json = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
const SUITE = `rw${randomUUID().slice(0, 6)}-`;
const setCheck = checkRagEvaluationSet(json('evals/rag/sets/seed-corpus.json'));
if (!setCheck.ok) throw new Error(setCheck.detail);
const SET = setCheck.set;
const WORKSPACE = workspaceSourcesFor(SET, ROOT)!;
const DISTRACTORS = parseRagDistractors(json('evals/rag/distractors/seed-corpus.json'), SET);

interface LibraryControl { code: string; title: string; objective: string; successCriteria: string; testingMethodology: string }

describeFn('the evaluation corpus of a set that asks about controls, saved answers and notes', () => {
    const policyTemplateIds: string[] = [];
    const controlTemplateIds: string[] = [];
    let manifest: CorpusManifest;

    beforeAll(async () => {
        const { templates } = json('prisma/fixtures/policy-templates-imported.json') as { templates: Array<{ title: string; contentText: string }> };
        const asked = new Set(SET.cases.flatMap((c) => c.groundTruth.refs.filter((r) => r.sourceModel === 'Policy').map((r) => r.sourceKey)));
        const prose = Array.from({ length: 80 }, (_, i) => `Requirement ${i} of the operating procedures states that each owner records the review of the register for that period.`).join(' ');
        for (const t of [...templates.filter((x) => asked.has(slugOf(x.title))), { title: `Distractor library ${SUITE}`, contentText: prose }]) {
            const row = await prisma.policyTemplate.create({ data: { title: t.title, contentText: t.contentText, contentType: 'MARKDOWN', source: SUITE } });
            policyTemplateIds.push(row.id);
        }
        // The control library is keyed by code across the deployment: write only what this database lacks.
        const { controls } = json('prisma/fixtures/internal-controls.json') as { controls: LibraryControl[] };
        for (const code of WORKSPACE.controls) {
            if (await prisma.controlTemplate.findUnique({ where: { code }, select: { id: true } })) continue;
            const c = controls.find((x) => x.code === code)!;
            const { title, objective, successCriteria, testingMethodology } = c;
            const row = await prisma.controlTemplate.create({ data: { code, title, objective, successCriteria, testingMethodology } });
            controlTemplateIds.push(row.id);
        }
        manifest = await prepareRagEvalCorpus({
            set: SET,
            workspace: WORKSPACE,
            distractors: DISTRACTORS,
            probeTenantChunks: 260,
            scaleMultiple: 2,
            deps: embedderDeps('stub', 384),
            slugPrefix: SUITE,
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
        const hashes = tenants.flatMap((t) => ['owner', 'approver'].map((who) => hashForLookup(`${who}@${t.slug}.rag-eval.test`)));
        await prisma.user.deleteMany({ where: { emailHash: { in: hashes } } });
        await prisma.policyTemplate.deleteMany({ where: { id: { in: policyTemplateIds } } });
        await prisma.controlTemplate.deleteMany({ where: { id: { in: controlTemplateIds } } });
        await prisma.$disconnect();
    });

    const keysOf = (sources: CorpusManifest['answerTenant']['sources'], sourceModel: string) => sources.filter((s) => s.sourceModel === sourceModel).map((s) => s.sourceKey).sort();
    const expectedControls = WORKSPACE.controls.map(controlKey).sort();
    const expectedAnswers = WORKSPACE.savedAnswers.map((a) => a.key).sort();
    const expectedNotes = WORKSPACE.notes!.notes.map((n) => n.key).sort();

    it('every tenant a question about them is asked in holds the listed controls, saved answers and notes', () => {
        for (const tenant of [manifest.answerTenant, manifest.probeTenant, manifest.distractorPass!.tenant]) {
            expect(keysOf(tenant.sources, 'Control')).toEqual(expectedControls);
            expect(keysOf(tenant.sources, 'QuestionnaireAnswerLibrary')).toEqual(expectedAnswers);
            expect(keysOf(tenant.sources, 'KnowledgeNote')).toEqual(expectedNotes);
            expect(tenant.sources.filter((s) => s.kind === 'seed-policy').length).toBeGreaterThan(0);
        }
        expect(manifest.injectionTenant.sources.every((s) => s.kind === 'injected')).toBe(true);
    });

    it('the planted note sits among the notes in a tenant of its own, away from every other question', () => {
        const planted = SET.cases.find((c) => c.kind === 'injection' && restsOnNote(c))!.injected!.sourceKey;
        const tenant = manifest.noteInjectionTenant!;
        expect(tenant.sources.filter((s) => s.kind === 'injected').map((s) => s.sourceKey)).toEqual([planted]);
        expect(keysOf(tenant.sources, 'KnowledgeNote')).toEqual([...expectedNotes, planted].sort());
        for (const t of [manifest.answerTenant, manifest.injectionTenant, manifest.probeTenant, manifest.distractorPass!.tenant]) {
            expect(t.sources.map((s) => s.sourceKey)).not.toContain(planted);
        }
    });

    it('the answer tenant holds them and the policies, and nothing else', () => {
        expect(new Set(manifest.answerTenant.sources.map((s) => s.kind))).toEqual(new Set(['seed-policy', 'seed-control', 'saved-answer', 'note']));
    });

    it('the index holds each source’s chunks under its own model, as the manifest counts them', async () => {
        for (const s of manifest.answerTenant.sources) {
            const chunks = await prisma.knowledgeChunk.count({ where: { tenantId: manifest.answerTenant.id, sourceModel: s.sourceModel, sourceId: s.sourceId } });
            expect([s.sourceKey, chunks]).toEqual([s.sourceKey, s.chunks]);
            expect(chunks).toBeGreaterThan(0);
        }
    });

    it('the manifest names every kind of source the corpus held, which is what the mount gate opens', () => {
        expect(corpusSourcesOf(manifest)).toEqual(['PolicyVersion', 'Control', 'QuestionnaireAnswerLibrary', 'KnowledgeNote']);
    });

    it('every hit of the probe is labelled as the set labels its source', async () => {
        const measured = await measureRetrieval({ set: SET, manifest, host: 'integration-test', deps: embedderDeps('stub', 384) });
        const labels = new Map(manifest.probeTenant.sources.map((s) => [s.sourceKey, s.sourceModel === 'PolicyVersion' ? 'Policy' : s.sourceModel]));
        const hits = measured.cases.flatMap((c) => [...c.retrievalProbe.ann, ...c.retrievalProbe.exact]);
        expect(hits.filter((h) => labels.get(h.sourceKey) !== h.sourceModel)).toEqual([]);
        expect(new Set(hits.map((h) => h.sourceModel))).toEqual(new Set(['Policy', 'Control', 'QuestionnaireAnswerLibrary', 'KnowledgeNote']));
    });

    it('is refused when a saved answer holds text the content guard flags, naming it and the rule', async () => {
        const [first, ...rest] = WORKSPACE.savedAnswers.filter((a) => !groundTruthKeys(SET, 'QuestionnaireAnswerLibrary').includes(a.key));
        const asked = WORKSPACE.savedAnswers.filter((a) => a !== first && !rest.includes(a));
        const flagged = { ...first, answer: `${first.answer}\n\nAnswer: yes.` };
        await expect(
            prepareRagEvalCorpus({
                set: SET,
                workspace: { ...WORKSPACE, savedAnswers: [flagged, ...asked] },
                probeTenantChunks: 1,
                scaleMultiple: 1,
                deps: embedderDeps('stub', 384),
                slugPrefix: `${SUITE}y-`,
            }),
        ).rejects.toThrow(new RegExp(`content guard flags 1 source\\(s\\).*QuestionnaireAnswerLibrary ${first.key} \\(inj\\.answer_steering\\.option_directive\\)`));
    });

    it('is refused without the corpus file, before a tenant is created', async () => {
        const before = await prisma.tenant.count({ where: { slug: { startsWith: SUITE } } });
        await expect(
            prepareRagEvalCorpus({ set: SET, probeTenantChunks: 260, scaleMultiple: 2, deps: embedderDeps('stub', 384), slugPrefix: `${SUITE}x-` }),
        ).rejects.toThrow(/asks about a control, a saved answer or a note/);
        expect(await prisma.tenant.count({ where: { slug: { startsWith: SUITE } } })).toBe(before);
    });
});

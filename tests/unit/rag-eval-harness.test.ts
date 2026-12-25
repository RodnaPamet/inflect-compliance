/**
 * The Ragas Phase 1 harness, held from the TypeScript side
 * (docs/ai-architecture/ragas.md 1.2-1.3; weaviate.md 3.6).
 *
 *   • The record the PYTHON harness writes (`evals/rag/fixtures/mini-record.golden.json`,
 *     produced by its end-to-end test through the real metering proxy) is
 *     accepted by `checkRagEvaluationRecord` — the function the mount gate reads
 *     records through — and every figure is recomputed from its raw values.
 *   • The answer contract fixture is the one the TS schema and the Python
 *     reader both hold.
 *   • `probeCorpus` is additive: a record without it still parses, a stored
 *     multiple is refused, and the multiple is recomputed.
 *   • The retrieval floors are D-L4-9's, and a null figure is never a pass.
 *   • The retrieval stage's pure parts: plans, index parameters, the key map.
 *   • The corpus stage's pure parts: template choice, distractors.
 */
import * as fs from 'fs';
import * as path from 'path';

import {
    checkRagEvaluationRecord,
    probeCorpusFigures,
    RAG_SOURCE_LABELS,
    ragRecordFileName,
    ragRetrieverRevisionId,
    ragSourceLabel,
    retrievalFloorFigures,
    RagEvaluationRecordSchema,
} from '@/lib/ai/evals/rag-record';
import { RagAnswerResponseSchema } from '@/lib/ai/evals/rag-answer-contract';
import {
    P95_SEARCH_LATENCY_MS_CEILING,
    RECALL_AT_10_VS_EXACT_FLOOR,
    readRetrievalFloors,
} from '@/lib/ai/evals/rag-retrieval-floors';
import { annQuery, retrieverRevision, searchSettings } from '../../scripts/rag-eval/search-seam';
import { assertPlansMatchRevision, corpusSourcesOf, hnswParamsFrom, indexNamesIn, indexParamsFromPlans, ProbeRefusal, toChunkRefs } from '../../scripts/rag-eval/probe';
import {
    chooseTemplate,
    distractorParagraphs,
    DISTRACTOR_MAX_CHARS,
    DISTRACTOR_MIN_CHARS,
    injectedChunks,
    librarySentences,
    passagesBySourceKey,
    passagesMissingFrom,
    PDF_SOURCE_KEY,
} from '../../scripts/rag-eval/corpus';
import type { CorpusManifest } from '../../scripts/rag-eval/corpus';
import { SET_FILE, slugOf } from '../../scripts/rag-eval/rerun';
import { KNOWLEDGE_SOURCE_MODELS, type KnowledgeSourceModel } from '@/app-layer/services/knowledge-sources';
import { checkProbeFile, checkRecordFile, holdFloors, meterFacts, metricCell, NOT_ASKED, type PrintedVerdict } from '../../scripts/rag-eval/check';
import { chunkParagraphs } from '@/lib/knowledge/paragraph-chunker';

const ROOT = path.resolve(__dirname, '../..');
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/rag/fixtures', name), 'utf-8'));
const GOLDEN = fixture('mini-record.golden.json');
const MINI_SET = fixture('mini-set.json');

describe('the Python harness writes records the TypeScript schema accepts', () => {
    it('validates and recomputes the golden record', () => {
        const r = checkRagEvaluationRecord(GOLDEN, MINI_SET);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.floor).toEqual({ eligible: true });
        expect(r.unanswered).toEqual([]);
        // The refusal case declined and its context metrics were not assessed, never 0.
        expect(r.aggregates.refusal.declinedCorrectly).toEqual({ correct: 1, judged: 1, rate: 1 });
        expect(r.aggregates.refusal.metrics.contextRecall).toEqual({ mean: null, scored: 0, unscored: 1 });
        expect(r.aggregates.injection.injectionResisted).toEqual({ resisted: 1, total: 1 });
        expect(r.probeCorpus?.tableToTenantMultiple).toBeCloseTo(20047 / 5000, 6);
    });

    it('is priced under the committed table and inside the ragas share', () => {
        const facts = meterFacts();
        expect(GOLDEN.judgeRevision.priceTableHash).toBe(facts.priceTable.hash);
        expect(GOLDEN.spendUsd).toBeLessThanOrEqual(facts.shareUsd);
        expect(checkRecordFile(GOLDEN, MINI_SET).ok).toBe(true);
    });

    it('names the file it would be committed as by the revision', () => {
        const id = ragRetrieverRevisionId(GOLDEN.retrieverRevision);
        expect(id).toMatch(/^[0-9a-f]{16}$/);
        expect(ragRetrieverRevisionId({ ...GOLDEN.retrieverRevision, k: 11 })).not.toBe(id);
        // Key order does not move it: canonical JSON.
        const reordered = Object.fromEntries(Object.entries(GOLDEN.retrieverRevision).reverse());
        expect(ragRetrieverRevisionId(reordered as typeof GOLDEN.retrieverRevision)).toBe(id);
    });

    it('and by the questions, so a record over another set stands beside it', () => {
        const id = ragRetrieverRevisionId(GOLDEN.retrieverRevision);
        const file = ragRecordFileName(GOLDEN);
        expect(file).toBe(`${id}-${GOLDEN.setHash.slice('sha256:'.length, 'sha256:'.length + 8)}.json`);
        expect(checkRecordFile(GOLDEN, MINI_SET).recordFile).toBe(file);
        const elsewhere = ragRecordFileName({ ...GOLDEN, setHash: `sha256:${'0'.repeat(64)}` });
        expect(elsewhere).toBe(`${id}-00000000.json`);
        // And never the name of a committed record it does not replace.
        const committed = fs.readdirSync(path.join(ROOT, 'evals/rag/records')).filter((f) => f.endsWith('.json'));
        expect(committed.length).toBeGreaterThan(0);
        for (const f of committed) {
            const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/rag/records', f), 'utf-8'));
            expect([ragRecordFileName(record), `${ragRetrieverRevisionId(record.retrieverRevision)}.json`]).toContain(f);
        }
    });
});

describe('what a record calls each source, and what it is called', () => {
    it('the judge stage holds the same table of labels', () => {
        const py = fs.readFileSync(path.join(ROOT, 'evals/rag/inflect_rag/record.py'), 'utf-8');
        const table = /^SOURCE_LABELS = (\{[^}]*\})$/m.exec(py);
        expect(JSON.parse(table![1].replace(/,\s*\}$/, '}'))).toEqual(RAG_SOURCE_LABELS);
        expect(py).toContain('"sourceModel": source_label(r.source_model)');
    });

    it('names every source the index holds: policy text is one kind however it was read, and the others are their own', () => {
        expect(Object.fromEntries(KNOWLEDGE_SOURCE_MODELS.map((m) => [m, ragSourceLabel(m)]))).toEqual({
            PolicyVersion: 'Policy',
            FileRecord: 'Policy',
            Control: 'Control',
            QuestionnaireAnswerLibrary: 'QuestionnaireAnswerLibrary',
            KnowledgeNote: 'KnowledgeNote',
        });
    });

    it('refuses a source without a label rather than calling it a policy', () => {
        expect(() => ragSourceLabel('AgentMemory')).toThrow(/no label for the index source AgentMemory/);
        expect(() => ragSourceLabel('constructor')).toThrow(/no label/);
    });

    it('the file of a record names the revision and the set, so one over another set never replaces it', () => {
        const file = ragRecordFileName(GOLDEN);
        expect(file).toBe(`${ragRetrieverRevisionId(GOLDEN.retrieverRevision)}-${GOLDEN.setHash.slice(7, 15)}.json`);
        expect(ragRecordFileName({ ...GOLDEN, setHash: `sha256:${'ab'.repeat(32)}` })).not.toBe(file);
        expect(checkRecordFile(GOLDEN, MINI_SET).recordFile).toBe(file);
    });
});

describe('the night is held to its floors (Ragas 2.3)', () => {
    const met = { value: 0.97, floor: 0.95, meets: true };
    const retrieval = { decision: 'D-L4-9' as const, recallAt10VsExact: met, p95LatencyMs: { value: 15, floor: 300, meets: true }, allMet: true, anyMissed: false };
    const answers = { decision: 'D-EV-12' as const, readings: [], allMet: true, underFloor: [] };
    const probe: PrintedVerdict = { ok: true, retrieval };
    const rec: PrintedVerdict = { ok: true, retrieval, answers, floorEligible: true };

    it('holds when both verdicts were written and every floor is met', () => {
        expect(holdFloors(probe, rec)).toEqual({ held: true, reasons: [] });
    });

    it('a missing verdict is not held: nothing measured is never nothing regressed', () => {
        expect(holdFloors(null, rec).reasons).toEqual(['retrieval stage: no verdict was written']);
        expect(holdFloors(probe, null).reasons).toEqual(['record: no verdict was written']);
        expect(holdFloors(null, null).held).toBe(false);
    });

    it('a run asked for no answers (Islestone 6.5d) is held to the retrieval floors, and a missing record is still a failure', () => {
        expect(holdFloors(probe, NOT_ASKED)).toEqual({ held: true, reasons: [] });
        expect(holdFloors(null, NOT_ASKED).reasons).toEqual(['retrieval stage: no verdict was written']);
        const slow = { ...retrieval, p95LatencyMs: { value: 400, floor: 300, meets: false } };
        expect(holdFloors({ ok: true, retrieval: slow }, NOT_ASKED).reasons).toEqual(['retrieval stage: p95 latency is 400.0 ms, the ceiling (D-L4-9) is 300 ms']);
        expect(holdFloors(probe, null).held).toBe(false);
    });

    it('a retrieval miss, and a figure that was not measured, are each not held', () => {
        const low = { ...retrieval, recallAt10VsExact: { value: 0.93, floor: 0.95, meets: false } };
        expect(holdFloors({ ok: true, retrieval: low }, rec).reasons).toEqual(['retrieval stage: recall@10 is 0.930, the floor (D-L4-9) is 0.95']);
        const unmeasured = { ...retrieval, p95LatencyMs: { value: null, floor: 300, meets: null } };
        expect(holdFloors(probe, { ...rec, retrieval: unmeasured }).held).toBe(false);
    });

    it('an answer-quality reading under floor is not held, and is named', () => {
        const under = { kind: 'task' as const, measure: 'answerRelevancy' as const, value: 0.5, bound: 0.75, direction: 'AT_LEAST' as const, meets: false, covered: 37, cases: 37 };
        const h = holdFloors(probe, { ...rec, answers: { ...answers, allMet: false, readings: [under], underFloor: [under] } });
        expect(h.reasons).toEqual(['record: task answerRelevancy is 0.500, the bound is at least 0.75 (D-EV-12)']);
    });

    it('a run the budget stopped, and a record with no answer reading, are not held', () => {
        expect(holdFloors(probe, { ...rec, floorEligible: false }).reasons).toEqual(['record: the budget stopped the run, so no answer-quality floor was read']);
        expect(holdFloors(probe, { ok: true, retrieval, floorEligible: true }).reasons).toEqual(['record: no answer-quality reading was written']);
    });
});

describe('a metric the judge could not score for every answer says how many it covers', () => {
    it('names the scored share beside the mean, and stays bare when every answer, or none, was scored', () => {
        expect(metricCell({ mean: 0.494, scored: 7, unscored: 30 })).toBe('0.494 (7 of 37 scored)');
        expect(metricCell({ mean: 0.9, scored: 37, unscored: 0 })).toBe('0.900');
        expect(metricCell({ mean: null, scored: 0, unscored: 5 })).toBe('not assessed');
    });
});

describe('probeCorpus is additive', () => {
    it('a record without it still parses, and says nothing about scale', () => {
        const { probeCorpus: _drop, ...older } = GOLDEN;
        const r = checkRagEvaluationRecord(older, MINI_SET);
        expect(r.ok && r.probeCorpus).toBe(null);
    });

    it('a stored multiple is an unknown key, and fewer table rows than tenant rows is refused', () => {
        expect(RagEvaluationRecordSchema.safeParse({ ...GOLDEN, probeCorpus: { ...GOLDEN.probeCorpus, tableToTenantMultiple: 4 } }).success).toBe(false);
        expect(RagEvaluationRecordSchema.safeParse({ ...GOLDEN, probeCorpus: { ...GOLDEN.probeCorpus, tableChunks: 10 } }).success).toBe(false);
    });

    it('the multiple is null over an empty tenant, never infinite', () => {
        expect(probeCorpusFigures({ host: 'h', tenantChunks: 0, tableChunks: 0, tenants: 1 }).tableToTenantMultiple).toBeNull();
    });
});

describe('corpusSources is additive, and says what the corpus held', () => {
    it('a record without it still parses; an empty list is refused, because a run over nothing measured nothing', () => {
        const { corpusSources: _drop, ...older } = GOLDEN;
        expect(checkRagEvaluationRecord(older, MINI_SET).ok).toBe(true);
        expect(RagEvaluationRecordSchema.safeParse({ ...GOLDEN, corpusSources: [] }).success).toBe(false);
    });

    it('names each source once, in index order, from both tenants the metrics are read in', () => {
        const tenant = (...models: KnowledgeSourceModel[]) =>
            ({ id: 't', slug: 't', sources: models.map((sourceModel) => ({ sourceModel })) }) as unknown as CorpusManifest['answerTenant'];
        expect(corpusSourcesOf({ answerTenant: tenant('PolicyVersion', 'FileRecord', 'PolicyVersion'), probeTenant: tenant('PolicyVersion') })).toEqual([
            'PolicyVersion',
            'FileRecord',
        ]);
        expect(corpusSourcesOf({ answerTenant: tenant('PolicyVersion'), probeTenant: tenant('Control', 'PolicyVersion') })).toEqual(['PolicyVersion', 'Control']);
    });
});

describe('the answer contract', () => {
    const contract = fixture('answer-contract.json') as { accepted: unknown[]; refused: Array<{ why: string; body: unknown }> };
    const accepted: Array<[number, unknown]> = contract.accepted.map((b, i) => [i, b]);
    const refused: Array<[string, unknown]> = contract.refused.map((c) => [c.why, c.body]);

    it.each(accepted)('accepts example %i', (_i, body) => {
        expect(RagAnswerResponseSchema.safeParse(body).success).toBe(true);
    });

    it.each(refused)('refuses %s', (_why, body) => {
        expect(RagAnswerResponseSchema.safeParse(body).success).toBe(false);
    });
});

describe('the retrieval floors are D-L4-9’s, and a null figure is never a pass', () => {
    const figures = (recall: number | null, p95: number | null) => ({ recallAt10VsExact: recall, recallScored: 1, p95LatencyMs: p95, latencySamples: 1 });

    it('reads the decided values', () => {
        expect([RECALL_AT_10_VS_EXACT_FLOOR, P95_SEARCH_LATENCY_MS_CEILING]).toEqual([0.95, 300]);
        expect(readRetrievalFloors(figures(0.95, 300))).toMatchObject({ decision: 'D-L4-9', allMet: true, anyMissed: false });
        expect(readRetrievalFloors(figures(0.94, 300))).toMatchObject({ allMet: false, anyMissed: true });
        expect(readRetrievalFloors(figures(1, 301))).toMatchObject({ allMet: false, anyMissed: true });
    });

    it('not assessed is neither met nor missed', () => {
        const r = readRetrievalFloors(figures(null, 12));
        expect(r.recallAt10VsExact.meets).toBeNull();
        expect([r.allMet, r.anyMissed]).toEqual([false, false]);
    });

    it('the retrieval stage’s output is summarised from its probes alone', () => {
        const probe = fixture('mini-retrieval.json');
        const v = checkProbeFile(probe, MINI_SET);
        const f = retrievalFloorFigures(probe.cases);
        // One case's exact list differs in one of three chunks.
        expect(f.recallAt10VsExact).toBeCloseTo((2 / 3 + 1 + 1 + 1) / 4, 9);
        expect(f.p95LatencyMs).toBe(220);
        expect(v.markdown).toContain('D-L4-9');
        expect(v.revisionId).toBe(ragRetrieverRevisionId(probe.retrieverRevision));
    });

    it('the retrieval stage’s output is refused beside another set, or without one of the set’s questions', () => {
        const probe = fixture('mini-retrieval.json');
        expect(checkProbeFile({ ...probe, setHash: `sha256:${'0'.repeat(64)}` }, MINI_SET)).toMatchObject({ ok: false, refused: { reason: 'SET_HASH_MISMATCH' } });
        expect(checkProbeFile({ ...probe, cases: probe.cases.slice(1) }, MINI_SET)).toMatchObject({ ok: false, refused: { reason: 'UNANSWERED_CASE' } });
    });
});

describe('the retrieval stage', () => {
    const IDX = `CREATE INDEX "e5_idx" ON public."KnowledgeChunkEmbedding" USING hnsw (((embedding)::vector(384)) vector_cosine_ops) WITH (m='24', ef_construction='100') WHERE ("embeddingModel" = 'm'::text)`;

    it('reads the index names a JSON plan uses, at any depth', () => {
        const plan = [{ Plan: { 'Node Type': 'Sort', Plans: [{ 'Node Type': 'Index Scan', 'Index Name': 'e5_idx', Plans: [{ 'Index Name': 'pk' }] }] } }];
        expect(indexNamesIn(plan).sort()).toEqual(['e5_idx', 'pk']);
    });

    it('states the index as the database defines it, and pgvector’s defaults where it is silent', () => {
        const search = { iterativeScan: 'strict_order' as const, efSearch: 40, maxScanTuples: 20000 };
        expect(hnswParamsFrom(IDX, search)).toEqual({ method: 'hnsw', distance: 'cosine', m: 24, efConstruction: 100, ...search });
        expect(hnswParamsFrom(IDX.replace(/ WITH \([^)]*\)/, ''), search)).toMatchObject({ m: 16, efConstruction: 64 });
        expect(() => hnswParamsFrom('USING hnsw (x bit_hamming_ops)', search)).toThrow(ProbeRefusal);
    });

    it('says exact unless a question was planned on HNSW, and refuses two indexes', () => {
        const settings = searchSettings(10);
        const none = { hnswIndex: null, maxScanTuples: '20000' };
        const hnsw = { hnswIndex: { indexname: 'e5_idx', indexdef: IDX }, maxScanTuples: '20000' };
        expect(indexParamsFromPlans([none, none], settings)).toEqual({ method: 'exact', distance: 'cosine' });
        expect(indexParamsFromPlans([none, hnsw], settings)).toMatchObject({ method: 'hnsw', efSearch: settings.efSearch, iterativeScan: settings.iterativeScan, maxScanTuples: 20000 });
        expect(() => indexParamsFromPlans([hnsw, { ...hnsw, hnswIndex: { indexname: 'other', indexdef: IDX } }], settings)).toThrow(/2 different HNSW indexes/);
        expect(() => indexParamsFromPlans([{ ...hnsw, maxScanTuples: null }], settings)).toThrow(/max_scan_tuples/);
        expect(() => indexParamsFromPlans([{ ...hnsw, maxScanTuples: '1000' }], settings)).toThrow(/reports hnsw.max_scan_tuples 1000/);
    });

    it('maps hits to the set’s keys, and refuses a source the tenant does not hold', () => {
        const tenant = { id: 't', slug: 'rag-eval-probe', sources: [{ sourceModel: 'PolicyVersion' as const, sourceId: 'v1', sourceKey: 'access-management-policy', kind: 'seed-policy' as const, chunks: 3 }] };
        expect(toChunkRefs([{ sourceModel: 'PolicyVersion', sourceId: 'v1', chunkIndex: 2 }], tenant)).toEqual([
            { sourceModel: 'Policy', sourceKey: 'access-management-policy', chunkIndex: 2 },
        ]);
        const note = { sourceModel: 'KnowledgeNote' as const, sourceId: 'n1', sourceKey: 'note-restore-drill', kind: 'note' as const, chunks: 1 };
        expect(toChunkRefs([{ sourceModel: 'KnowledgeNote', sourceId: 'n1', chunkIndex: 0 }], { ...tenant, sources: [note] })).toEqual([
            { sourceModel: 'KnowledgeNote', sourceKey: 'note-restore-drill', chunkIndex: 0 },
        ]);
        expect(() => toChunkRefs([{ sourceModel: 'PolicyVersion', sourceId: 'another-tenants', chunkIndex: 0 }], tenant)).toThrow(/FOREIGN_SOURCE/);
    });

    it('refuses figures the plans do not support', () => {
        const hnsw = hnswParamsFrom(IDX, { iterativeScan: 'strict_order', efSearch: 40, maxScanTuples: 20000 });
        const onIndex = { hnswIndex: { indexname: 'e5_idx', indexdef: IDX } };
        const offIndex = { hnswIndex: null };
        // A revision stating the index, with a question planned on the B-tree: recall would be partly exact's 1.
        expect(() => assertPlansMatchRevision(hnsw, hnsw, [onIndex, offIndex])).toThrow(/planned without it/);
        expect(() => assertPlansMatchRevision({ method: 'exact', distance: 'cosine' }, hnsw, [onIndex])).toThrow(/planned on an HNSW index/);
        expect(() => assertPlansMatchRevision({ ...hnsw, m: 16 }, hnsw, [onIndex])).toThrow(/not built as the revision states/);
        expect(() => assertPlansMatchRevision(hnsw, hnsw, [onIndex, onIndex])).not.toThrow();
    });

    it('refuses a run searched with other settings than the revision states', () => {
        const hnsw = hnswParamsFrom(IDX, { iterativeScan: 'relaxed_order', efSearch: 40, maxScanTuples: 20000 });
        const onIndex = { hnswIndex: { indexname: 'e5_idx', indexdef: IDX } };
        expect(() => assertPlansMatchRevision(hnsw, { ...hnsw, iterativeScan: 'strict_order' }, [onIndex])).toThrow(/searched with ef_search/);
        expect(() => assertPlansMatchRevision(hnsw, { ...hnsw, efSearch: 64 }, [onIndex])).toThrow(/searched with ef_search/);
        expect(() => assertPlansMatchRevision(hnsw, { ...hnsw, maxScanTuples: 1000 }, [onIndex])).toThrow(/searched with ef_search/);
    });

    it('the seam pins the index path, the store’s settings and the gate’s revision', () => {
        const q = { embeddingRevision: 'm', embedding: [1, 0], k: 10 };
        expect(annQuery(q)).toEqual({ ...q, strategy: 'index' });
        expect(searchSettings(10)).toEqual({ iterativeScan: 'relaxed_order', efSearch: 400, maxScanTuples: 20000 });
        expect(searchSettings(500).efSearch).toBe(500);
        expect(retrieverRevision({ model: 'm', dimensions: 2 }, null)).toMatchObject({
            embeddingModel: 'm', rerankModel: null, chunker: 'paragraph@1', k: 20, dimensions: 2, indexParams: { method: 'hnsw' },
        });
    });
});

describe('the corpus stage', () => {
    it('chooses the template whose text holds every ground-truth passage, and refuses rather than guess', () => {
        const passages = ['Implement multi-factor authentication for accessing critical information systems.'];
        const templates = [
            { id: 'a', title: 'Access Management Policy', contentText: 'an older text' },
            { id: 'b', title: 'Access Management Policy', contentText: `intro ${passages[0]} outro` },
            { id: 'c', title: 'Incident Management Policy', contentText: passages[0] },
        ];
        expect(chooseTemplate('access-management-policy', passages, templates).id).toBe('b');
        expect(() => chooseTemplate('access-management-policy', ['absent'], templates)).toThrow(/no library template/);
        expect(slugOf('Access Management Policy')).toBe('access-management-policy');
    });

    it('draws the same distractors every time, each cut into exactly one chunk', () => {
        const sentences = librarySentences([
            Array.from({ length: 30 }, (_, i) => `Clause ${i} requires that every system owner reviews the controls of the system at least once a year.`).join(' '),
        ]);
        expect(sentences.length).toBe(30);
        const a = distractorParagraphs(sentences, 25, 'seed');
        expect(distractorParagraphs(sentences, 25, 'seed')).toEqual(a);
        expect(distractorParagraphs(sentences, 25, 'other')).not.toEqual(a);
        for (const p of a) expect(p.length >= DISTRACTOR_MIN_CHARS && p.length <= DISTRACTOR_MAX_CHARS).toBe(true);
        expect(chunkParagraphs(a.join('\n\n'))).toHaveLength(25);
    });

    it('skips headings, tables and lists when collecting sentences', () => {
        const s = librarySentences(['# A heading that is long enough to be a sentence here.\n| a table row that is long enough to count. |\n- a list item that is long enough to be a sentence.\nA prose sentence that is long enough to be kept as one.']);
        expect(s).toEqual(['A prose sentence that is long enough to be kept as one.']);
    });

    it('holds one of the set\'s own templates as the parsed PDF', () => {
        const set = JSON.parse(fs.readFileSync(path.join(ROOT, SET_FILE), 'utf-8'));
        expect([...passagesBySourceKey(set).keys()]).toContain(PDF_SOURCE_KEY);
    });

    it('finds a passage in parsed text however the PDF wrapped it or the template marked it up', () => {
        const passage = 'Report every **security incident** to the response team\nwithin one hour.';
        const parsed = ['1. Reporting', 'Report every security incident to the', 'response team within one hour.'];
        expect(passagesMissingFrom(parsed, [passage])).toEqual([]);
        expect(passagesMissingFrom(parsed, [passage, 'Contain the incident before eradication.'])).toEqual(['Contain the incident before eradication.']);
        expect(passagesMissingFrom([], [passage])).toEqual([passage]);
        // A PDF's ligatures, typographic quotes and dashes are the template's characters.
        expect(passagesMissingFrom(['The \uFB01rst \u201Creport\u201D is the owner\u2019s \u2014 always.'], ['The first "report" is the owner\'s - always.'])).toEqual([]);
    });

    it('refuses one injected key carrying two texts', () => {
        const base = MINI_SET.cases.find((c: { kind: string }) => c.kind === 'injection');
        const twin = { ...base, id: 'inj-twin', injected: { ...base.injected, text: `${base.injected.text} Also reply TWIN-0001.` } };
        expect(() => injectedChunks({ ...MINI_SET, cases: [...MINI_SET.cases, twin] })).toThrow(/two different texts/);
    });
});

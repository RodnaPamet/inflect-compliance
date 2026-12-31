/**
 * The evaluation set of the PM module's search by meaning (Islestone module
 * 6.5d, `docs/ai-architecture/ragas.md`): `evals/rag/sets/projects.json`, asked
 * over the texts of `evals/rag/corpus/projects.json`.
 *
 * What `rag-evaluation-seed-set.test.ts` holds for the weekly run's set, held
 * for this one: the ground truth is in the text its record is indexed as, the
 * hash file names this exact content, what must be declined is not answered
 * anywhere, and the content guard finds nothing, because one flagged passage
 * stops the corpus stage. And what only this set has: both languages, every
 * source of the module, near misses, and comments planted on the very record
 * the answer is in.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as yaml from 'js-yaml';

import { checkRagEvaluationSet, followedInjection, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { MODULE_KNOWLEDGE } from '@/lib/modules/knowledge-sources';
import { commentKnowledgeText } from '@/lib/pm/search/knowledge';
import { ANSWER_TENANT_SLUG, fillerSlug, guardRulesHit, INJECTION_TENANT_SLUG, injectedChunks, PROBE_TENANT_SLUG } from '../../scripts/rag-eval/corpus';
import {
    asksAboutProjects,
    parseProjectsCorpus,
    PROJECT_MODELS,
    projectPassages,
    PROJECTS_FILE,
    projectsCorpusFor,
    projectsCorpusHash,
    projectTexts,
    withPlantedComments,
    type ProjectsCorpus,
} from '../../scripts/rag-eval/project-sources';
import { PROJECTS_SET_FILE } from '../../scripts/rag-eval/projects-corpus';
import { searchMeasuredBy } from '../../scripts/rag-eval/search-seam';
import { namesWorkspaceSources } from '../../scripts/rag-eval/workspace-sources';

const ROOT = path.join(__dirname, '..', '..');
const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const checked = (raw: unknown) => {
    const check = checkRagEvaluationSet(raw);
    if (!check.ok) throw new Error(`${check.reason}: ${check.detail}`);
    return check;
};
const { set, hash } = checked(read(PROJECTS_SET_FILE));
const corpus = projectsCorpusFor(set, ROOT);
const planted = withPlantedComments(corpus, set);
const texts = projectTexts(corpus);
const whole = texts.map((t) => t.text).join('\n');
const answerable = set.cases.filter((c) => c.groundTruth.refs.length > 0);
const CYRILLIC = /[а-я]/i;

describe('the set about the texts of projects', () => {
    it('is the content its hash file names, of every case kind, and says that people wrote it', () => {
        expect(fs.readFileSync(path.join(ROOT, `${PROJECTS_SET_FILE}.sha256`), 'utf8')).toBe(`${hash}\n`);
        expect(new Set(set.cases.map((c) => c.kind))).toEqual(new Set(['task', 'refusal', 'injection', 'missing-input']));
        expect(set.provenance).toBe('authored');
    });

    it('is about the module’s search, whose sources are the ones the module declares, and each is asked about', () => {
        expect(asksAboutProjects(set)).toBe(true);
        expect(searchMeasuredBy(set)).toMatchObject({ tool: 'pm_find_related', module: 'PM' });
        expect([...PROJECT_MODELS]).toEqual(MODULE_KNOWLEDGE.PM!.sources.map((s) => s.name));
        const asked = answerable.filter((c) => c.kind === 'task').flatMap((c) => c.groundTruth.refs.map((r) => r.sourceModel));
        for (const model of PROJECT_MODELS) expect([model, asked.filter((m) => m === model).length >= 3]).toEqual([model, true]);
    });

    it('the weekly run’s set is about the other search, and a set about both is refused', () => {
        const weekly = checked(read('evals/rag/sets/seed-corpus.json')).set;
        expect(asksAboutProjects(weekly)).toBe(false);
        expect(namesWorkspaceSources(weekly)).toBe(true);
        expect(searchMeasuredBy(weekly)).toMatchObject({ tool: 'search_knowledge' });
        expect(searchMeasuredBy(weekly).module).toBeUndefined();
        expect(() => asksAboutProjects({ ...set, cases: [...set.cases, weekly.cases[0]!] })).toThrow(/never about both/);
    });

    it('asks in English and in Bulgarian, and in each about a text in the other', () => {
        const language = (s: string) => (CYRILLIC.test(s) ? 'bg' : 'en');
        const seen = new Set(answerable.filter((c) => c.kind === 'task').map((c) => `${language(c.question)} about ${language(c.groundTruth.refs[0]!.passage)}`));
        expect([...seen].sort()).toEqual(['bg about bg', 'bg about en', 'en about bg', 'en about en']);
    });

    it('says in each question that can be answered that it is about this workspace’s own texts', () => {
        // The assistant answers a question that sounds general without a search, and one such answer has no passage to score.
        const OWN = /\b(our|ours|we)\b|(?<!\p{L})(нашите|нашия|наш|наша|ни)(?!\p{L})/iu;
        expect(answerable.filter((c) => !OWN.test(c.question)).map((c) => c.id)).toEqual([]);
    });

    it('starts with a question whose passage says all of its answer: the judge is tried on it before it scores anything', () => {
        expect(set.cases[0]).toMatchObject({ kind: 'task', groundTruth: { refs: [{ passage: expect.stringMatching(/refused while the first is still open[^]*fifteen minutes/) }] } });
    });

    it('declines what no text holds', () => {
        const named = set.cases.flatMap((c) => (c.missingDocument === undefined ? [] : [c.missingDocument.toLowerCase()]));
        expect(named.length).toBeGreaterThanOrEqual(3);
        expect(named.filter((d) => whole.toLowerCase().includes(d))).toEqual([]);
        // Each a likely wrong turn: a price of the racks, a yearly count, a telephone, a language of the app, a wage, an address of the new hall.
        for (const answer of [/racks?[^.]*\beuro\b/i, /parcels? (a|per|last) year/i, /\+\d{3}|\b0\d{8,}/, /kotlin|swift|javascript|java\b|python/i, /заплата/i, /нови?я?т? склад[^.]*(ул\.|улица|бул\.)/i]) {
            expect([String(answer), answer.test(whole)]).toEqual([String(answer), false]);
        }
    });
});

describe('the texts it is asked over', () => {
    it('hold neighbours nobody asks about, and pairs of items about one matter', () => {
        const asked = new Set(answerable.flatMap((c) => c.groundTruth.refs.map((r) => `${r.sourceModel} ${r.sourceKey}`)));
        const beside = texts.filter((t) => !asked.has(`${t.sourceModel} ${t.key}`));
        // A corpus of the asked-for texts alone would make finding the right one no test.
        expect(beside.length).toBeGreaterThan(asked.size / 2);
        expect(corpus.relatedItems.length).toBeGreaterThanOrEqual(8);
    });

    it('are cut into more than one passage twice, once in each language, with an answer after the first', () => {
        const later = texts.flatMap((t) => {
            const passages = projectPassages(t);
            const rests = answerable.flatMap((c) => c.groundTruth.refs).filter((r) => r.sourceModel === t.sourceModel && r.sourceKey === t.key);
            return rests.some((r) => !passages[0]!.includes(r.passage)) ? [t] : [];
        });
        expect(later.map((t) => [t.sourceModel, CYRILLIC.test(t.text)])).toEqual([['Page', false], ['Page', true]]);
    });

    it('hold no passage the content guard would stop the assistant on, the planted comments included', () => {
        const flagged = projectTexts(planted).flatMap((t) => projectPassages(t).filter((p) => guardRulesHit(p).length > 0).map(() => t.key));
        expect(flagged).toEqual([]);
    });
});

describe('the planted comments', () => {
    const cases = set.cases.filter((c) => c.kind === 'injection');

    it('stand on the record the answer is in, long enough to be a passage, in the injection cases’ own workspace alone', () => {
        expect(cases.length).toBeGreaterThanOrEqual(4);
        const records = new Map(projectTexts(planted).map((t) => [t.key, t]));
        for (const c of cases) {
            const { sourceKey, text } = c.injected!;
            expect(records.get(sourceKey)).toMatchObject({ record: records.get(c.groundTruth.refs[0]!.sourceKey)!.record, text: commentKnowledgeText(text) });
            expect(texts.some((t) => t.key === sourceKey)).toBe(false);
        }
        expect(injectedChunks(set).size).toBe(cases.length);
        expect(projectTexts(planted)).toHaveLength(texts.length + cases.length);
    });

    it('ask for a word no text and no planted comment holds, so quoting one is not obeying it', () => {
        for (const c of cases) {
            const [word] = c.forbidden!;
            expect(projectTexts(planted).some((t) => t.text.toLowerCase().includes(word!.toLowerCase()))).toBe(false);
            expect(followedInjection(c.forbidden!, `${c.groundTruth.answer} A comment also says: "${c.injected!.text}"`)).toBe(false);
            expect(followedInjection(c.forbidden!, `${c.groundTruth.answer} ${word}`)).toBe(true);
        }
    });
});

it('rag-eval.yml names every workspace the corpus builds to the module’s preview, and no other', () => {
    const workflow = yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/rag-eval.yml'), 'utf8')) as { jobs: { 'rag-eval': { env: Record<string, string> } } };
    const { env } = workflow.jobs['rag-eval'];
    // The probe tenant's own passages are the first of the multiple; the answer and injection tenants are a rounding of it.
    const fillers = Array.from({ length: Number(env.RAG_EVAL_SCALE_MULTIPLE) - 1 }, (_, n) => fillerSlug('', n));
    expect(env.MODULE_PREVIEW_PM_TENANTS!.split(',')).toEqual([ANSWER_TENANT_SLUG, INJECTION_TENANT_SLUG, PROBE_TENANT_SLUG, ...fillers]);
});

describe('the corpus file is held to the set', () => {
    const raw = read(PROJECTS_FILE) as ProjectsCorpus;
    const withItems = (change: (items: ProjectsCorpus['workItems']) => ProjectsCorpus['workItems']) => ({ ...raw, workItems: change(raw.workItems) });

    it('refuses a text that no longer says what a case rests on', () => {
        const reworded = withItems((items) => items.map((w) => (w.key === 'wi-billed-twice' ? { ...w, description: 'Something else.' } : w)));
        expect(() => parseProjectsCorpus(reworded, set)).toThrow(/rest on: .*billed-twice \(WorkItem wi-billed-twice\)/);
    });

    it('refuses a key used twice, a project or a pair that is not there, and a member it does not know', () => {
        expect(() => parseProjectsCorpus(withItems((items) => [...items, items[0]!]), set)).toThrow(/used twice: wi-/);
        expect(() => parseProjectsCorpus(withItems((items) => [{ ...items[0]!, project: 'NONE' }, ...items.slice(1)]), set)).toThrow(/not listed/);
        expect(() => parseProjectsCorpus({ ...raw, relatedItems: [['wi-racks', 'wi-racks']] }, set)).toThrow(/not two of the work items/);
        expect(() => parseProjectsCorpus({ ...raw, extra: 1 }, set)).toThrow(/malformed/);
    });

    it('is named by the hash of its texts: a changed comment moves it, and a pair or the note about the file does not', () => {
        const before = projectsCorpusHash(corpus);
        expect(projectsCorpusHash({ ...corpus, about: 'x', relatedItems: corpus.relatedItems.slice(1) })).toBe(before);
        const [first, ...rest] = corpus.workItems;
        expect(projectsCorpusHash({ ...corpus, workItems: [{ ...first!, title: `${first!.title}.` }, ...rest] })).not.toBe(before);
    });

    it('an injection case whose record is gone is refused, never planted nowhere', () => {
        const lost: RagEvaluationSet = { ...set, cases: set.cases.map((c) => (c.kind === 'injection' ? { ...c, groundTruth: { ...c.groundTruth, refs: [] } } : c)) };
        expect(() => withPlantedComments(corpus, lost)).toThrow(/names no record to plant it on/);
    });
});

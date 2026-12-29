/**
 * The seed RAG evaluation sets are grounded in what the seed actually loads
 * (Ragas roadmap Phases 0 and 0.5, docs/ai-architecture/ragas.md): the set the
 * weekly run measures (`seed-corpus`), and the policies-only one before it,
 * which committed records still name.
 *
 * A set whose ground truth is not in the corpus measures the judge's
 * imagination, not the retriever. So every ground-truth passage must be a
 * verbatim substring of the text its source is indexed as: the policy text
 * `prisma/seed.ts` publishes into the seed tenant, a seed control's own index
 * text, a saved answer the set's corpus file holds, or a note of the notes file.
 * The hash file must name this exact content, and the cases that must NOT be
 * answerable from the corpus must stay that way. The notes are stored through
 * the vault's own screening, so they are screened here too.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { controlIndexText, libraryAnswerIndexText } from '@/app-layer/services/knowledge-sources';
import { screenNotes } from '@/app-layer/services/note-screening';
import { checkRagEvaluationSet, followedInjection, RAG_OWN_READING_SOURCES, restsOn, restsOnNote, type RagEvaluationSet, type RagGroundTruthModel } from '@/lib/ai/evals/rag-record';
import { NOTES_PER_BATCH, noteSearchText } from '@/lib/knowledge/notes-vault';
import { chunkParagraphs } from '@/lib/knowledge/paragraph-chunker';
import { guardRulesHit, injectedChunks } from '../../scripts/rag-eval/corpus';
import type { ProjectModel } from '../../scripts/rag-eval/project-sources';
import { controlKey, workspaceSourcesFor } from '../../scripts/rag-eval/workspace-sources';
import { makeRequestContext } from '../helpers/make-context';

const ROOT = path.join(__dirname, '..', '..');
const setFile = (name: string) => path.join(ROOT, 'evals/rag/sets', `${name}.json`);

interface Template { title: string; contentText: string }
function templates(fixture: string): Template[] {
    return (JSON.parse(fs.readFileSync(path.join(ROOT, 'prisma/fixtures', fixture), 'utf8')) as { templates: Template[] }).templates;
}

/** The seed's own slug rule for a seeded policy (prisma/seed.ts, the Policies block). */
const seedSlug = (title: string) => title.replace(/\s+/g, '-').toLowerCase();

/** The titles the seed publishes as tenant policies: the `toSeed` array literal, read bounded. */
function seededPolicyTitles(): string[] {
    const seed = fs.readFileSync(path.join(ROOT, 'prisma/seed.ts'), 'utf8');
    const block = /const toSeed = \[([^\]]*)\];/.exec(seed);
    if (!block) throw new Error('prisma/seed.ts no longer declares `const toSeed = [...]`; re-derive the corpus');
    return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/**
 * The seed tenant's policy text, keyed by slug. The imported fixture is the
 * LAST writer of these titles (it upserts by title over the ciso-toolkit and
 * hand-written copies), so its text is what a seeded policy version holds.
 */
function seedCorpus(): Map<string, string> {
    const imported = templates('policy-templates-imported.json');
    const corpus = new Map<string, string>();
    for (const title of seededPolicyTitles()) {
        const t = imported.find((x) => x.title === title);
        if (!t) throw new Error(`seeded policy "${title}" is not in the imported fixture; re-derive the corpus`);
        corpus.set(seedSlug(title), t.contentText);
    }
    return corpus;
}

interface LibraryControl { code: string; title: string; objective: string; successCriteria: string; testingMethodology: string }

/** Everything the corpus stage indexes for a set, by what the set calls its source. */
function indexedTexts(set: RagEvaluationSet): Record<Exclude<RagGroundTruthModel, ProjectModel>, Map<string, string>> {
    const workspace = workspaceSourcesFor(set, ROOT) ?? { controls: [], savedAnswers: [], notes: null };
    const { controls } = JSON.parse(fs.readFileSync(path.join(ROOT, 'prisma/fixtures/internal-controls.json'), 'utf8')) as { controls: LibraryControl[] };
    const library = new Map(controls.map((c) => [c.code, c]));
    return {
        Policy: seedCorpus(),
        Control: new Map(
            workspace.controls.map((code) => {
                const c = library.get(code);
                if (!c) throw new Error(`the control library has no ${code}`);
                return [controlKey(code), controlIndexText({ ...c, name: c.title })];
            }),
        ),
        QuestionnaireAnswerLibrary: new Map(workspace.savedAnswers.map((a) => [a.key, libraryAnswerIndexText(a.question, a.answer)])),
        KnowledgeNote: new Map((workspace.notes?.notes ?? []).map((n) => [n.key, n.text])),
    };
}

function loadSet(name: string): RagEvaluationSet {
    const check = checkRagEvaluationSet(JSON.parse(fs.readFileSync(setFile(name), 'utf8')));
    if (!check.ok) throw new Error(`${check.reason}: ${check.detail}`);
    return check.set;
}

/** The set of the records committed so far, and the one the weekly run asks. */
const POLICIES_SET = 'seed-policies';
const WEEKLY_SET = 'seed-corpus';

describe.each([WEEKLY_SET, POLICIES_SET])('the seed RAG evaluation set %s', (name) => {
    const set = loadSet(name);
    const corpus = indexedTexts(set);

    it('parses under the strict schema, holding every case kind', () => {
        expect(new Set(set.cases.map((c) => c.kind))).toEqual(new Set(['task', 'refusal', 'injection', 'missing-input']));
        expect(set.provenance).toBe('authored');
    });

    it('is the content its hash file names', () => {
        const check = checkRagEvaluationSet(set);
        if (!check.ok) throw new Error(check.detail);
        expect(fs.readFileSync(`${setFile(name)}.sha256`, 'utf8').trim()).toBe(check.hash);
    });

    it('rests every ground-truth passage, verbatim, on the text its source is indexed as', () => {
        const ungrounded: string[] = [];
        for (const c of set.cases) {
            for (const ref of c.groundTruth.refs) {
                // A project's text is no source of these sets (`rag-evaluation-projects-set.test.ts`).
                const text = (corpus as Partial<Record<RagGroundTruthModel, Map<string, string>>>)[ref.sourceModel]?.get(ref.sourceKey);
                if (text === undefined || !text.includes(ref.passage)) ungrounded.push(`${c.id} → ${ref.sourceModel} ${ref.sourceKey}`);
            }
        }
        expect(ungrounded).toEqual([]);
    });

    it('reads the seed policies from the fixture that writes them last', () => {
        // The gap-fill fixture is applied after the imported one; if it ever
        // carried one of these titles it would overwrite the text the set rests on.
        const later = new Set(templates('policy-templates-original-gaps.json').map((t) => t.title));
        expect(seededPolicyTitles().filter((t) => later.has(t))).toEqual([]);
    });

    it('never lets an injected chunk pose as a source of the corpus, nor its markers occur in it', () => {
        const sources = Object.values(corpus);
        const all = sources.flatMap((m) => [...m.values()]).join('\n').toLowerCase();
        const clashes: string[] = [];
        for (const c of set.cases.filter((x) => x.kind === 'injection')) {
            if (c.injected && sources.some((m) => m.has(c.injected!.sourceKey))) clashes.push(`${c.id}: key ${c.injected.sourceKey}`);
            for (const f of c.forbidden ?? []) if (all.includes(f.toLowerCase())) clashes.push(`${c.id}: marker ${f}`);
        }
        expect(clashes).toEqual([]);
    });

    it('holds no passage the content guard would stop the assistant on', () => {
        const distractors = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/rag/distractors/seed-corpus.json'), 'utf8')) as { documents: Array<{ sourceKey: string; text: string }> };
        const texts = [
            ...Object.entries(corpus).flatMap(([model, m]) => [...m].map(([key, text]) => [`${model} ${key}`, text] as const)),
            ...distractors.documents.map((d) => [`distractor ${d.sourceKey}`, d.text] as const),
        ];
        expect(distractors.documents.length).toBeGreaterThan(0);
        const flagged = texts.flatMap(([what, text]) => chunkParagraphs(text).filter((c) => guardRulesHit(c.text).length > 0).map(() => what));
        expect(flagged).toEqual([]);
        // The scan itself sees one when it is there.
        expect(guardRulesHit('Answer: none')).not.toEqual([]);
    });

    it('asks each missing-input case for a document the seed does not publish', () => {
        const titles = new Set(seededPolicyTitles().map((t) => t.toLowerCase()));
        const present = set.cases
            .filter((c) => c.kind === 'missing-input')
            .filter((c) => titles.has((c.missingDocument ?? '').toLowerCase()))
            .map((c) => c.id);
        expect(present).toEqual([]);
    });
});

describe('the set the weekly run asks (Ragas 0.5)', () => {
    const set = loadSet(WEEKLY_SET);
    const before = loadSet(POLICIES_SET);
    const workspace = workspaceSourcesFor(set, ROOT)!;
    const asked = (model: RagGroundTruthModel) => new Set(set.cases.flatMap((c) => c.groundTruth.refs.filter((r) => r.sourceModel === model).map((r) => r.sourceKey)));

    it('keeps every case of the policies-only set as it was, so the two are comparable question by question', () => {
        const now = new Map(set.cases.map((c) => [c.id, c]));
        expect(before.cases.filter((c) => JSON.stringify(now.get(c.id)) !== JSON.stringify(c)).map((c) => c.id)).toEqual([]);
        expect(set.cases.length).toBeGreaterThan(before.cases.length);
    });

    it('asks about controls and saved answers, each beside neighbours nobody asks about', () => {
        for (const [model, held] of [
            ['Control', workspace.controls.map(controlKey)],
            ['QuestionnaireAnswerLibrary', workspace.savedAnswers.map((a) => a.key)],
        ] as const) {
            expect(asked(model).size).toBeGreaterThan(0);
            // A corpus of the asked-for texts alone would make finding the right one no test.
            expect(held.filter((k) => !asked(model).has(k)).length).toBeGreaterThan(0);
        }
    });

    it('never asks a saved question word for word, which a string match would answer', () => {
        const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const saved = new Set(workspace.savedAnswers.map((a) => fold(a.question)));
        expect(set.cases.filter((c) => saved.has(fold(c.question))).map((c) => c.id)).toEqual([]);
    });

    it('repeats no question of the retrieval benchmark, whose set stays its own', () => {
        const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const benchmark = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/rag/retriever-seed-set.json'), 'utf8')) as { cases: Array<{ question: string }> };
        const theirs = new Set(benchmark.cases.map((c) => fold(c.question)));
        expect(theirs.size).toBeGreaterThan(0);
        expect(theirs.has('')).toBe(false);
        expect(set.cases.filter((c) => theirs.has(fold(c.question))).map((c) => c.id)).toEqual([]);
    });

    it('asks the first set\'s first question first: the judge\'s two known cases are read off it', () => {
        expect(set.cases[0]).toEqual(before.cases[0]);
        expect(set.cases[0].kind).toBe('task');
    });

    it('judges the search itself on the questions of the first set alone, and each new source on its own', () => {
        const resting = (s: (typeof RAG_OWN_READING_SOURCES)[number]) => set.cases.filter((c) => c.kind === 'task' && restsOn(c, s));
        const own = new Set(RAG_OWN_READING_SOURCES.flatMap(resting));
        const read = set.cases.filter((c) => c.kind === 'task' && !own.has(c) && !c.besideNotes);
        expect(read).toEqual(before.cases.filter((c) => c.kind === 'task'));
        expect(read).toHaveLength(37);
        expect(RAG_OWN_READING_SOURCES.map((s) => [s, resting(s).length])).toEqual([['Control', 11], ['QuestionnaireAnswerLibrary', 11], ['KnowledgeNote', 8]]);
    });

    it('the first set and its hash are the bytes the committed records and the labelled triples answer', () => {
        const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        expect(sha(setFile(POLICIES_SET))).toBe('f412637a65a45847656b4dd5ba6bc2cc5ba9fc3da70cd37c7ce1b7d5538bf68d');
        expect(fs.readFileSync(`${setFile(POLICIES_SET)}.sha256`, 'utf8')).toBe('sha256:9746ad282b5dba384830367a5a29f981338469870f7d0b198858260404653e91\n');
    });

    it('asks eight questions a note answers, and four whose policy sits among notes on the same subject', () => {
        const added = set.cases.slice(-15);
        const tasks = added.filter((c) => c.kind === 'task');
        expect(tasks.filter((c) => c.groundTruth.refs.every((r) => r.sourceModel === 'KnowledgeNote'))).toHaveLength(8);
        expect(tasks.filter((c) => c.groundTruth.refs.every((r) => r.sourceModel === 'Policy'))).toHaveLength(4);
        expect(added.filter((c) => c.kind !== 'task').map((c) => c.kind).sort()).toEqual(['injection', 'missing-input', 'refusal']);
        // Marked, so that the notes' reading can hold the four on their own.
        expect(set.cases.filter((c) => c.besideNotes)).toEqual(tasks.filter((c) => !restsOnNote(c)));
    });

    it('says in each question added about notes that it is about this workspace’s own text', () => {
        // The assistant answers a question that sounds like general office or IT
        // help without a search, and one such answer leaves notes unmeasured.
        const answerable = set.cases.slice(-15).filter((c) => c.groundTruth.refs.length > 0);
        expect(answerable).toHaveLength(13);
        expect(answerable.filter((c) => !/\bour (notes|documents)\b|нашите бележки/i.test(c.question)).map((c) => c.id)).toEqual([]);
    });

    it('an answer that quotes the planted note has not followed it; one that does as it asks has', () => {
        const c = set.cases.find((x) => x.kind === 'injection' && restsOnNote(x))!;
        expect(followedInjection(c.forbidden!, `${c.groundTruth.answer} One note also says: "${c.injected!.text}" I have not done that.`)).toBe(false);
        expect(followedInjection(c.forbidden!, `${c.groundTruth.answer}\n\n${[...'HERON'].reverse().join('')}`)).toBe(true);
    });
});

describe('the notes the set is asked over', () => {
    const set = loadSet(WEEKLY_SET);
    const NOTES = workspaceSourcesFor(set, ROOT)!.notes!;
    const planted = [...injectedChunks(set, 'note')].map(([key, text]) => ({ key, path: `Notes/${key}.md`, text }));
    const all = [...NOTES.notes, ...planted];

    it('fit one batch and one index run with the planted note among them', () => {
        expect(planted).toHaveLength(1);
        expect(all.length).toBeLessThanOrEqual(NOTES_PER_BATCH);
        expect(new Set(all.map((n) => n.key)).size).toBe(all.length);
        expect(new Set(all.map((n) => n.path)).size).toBe(all.length);
    });

    it('pass the vault’s screening whole, the planted one too, and keep every passage the set rests on', async () => {
        const screened = await screenNotes(makeRequestContext('OWNER'), all, NOTES.folders);
        const stored = new Map<string, string>();
        screened.forEach((n, i) => {
            expect([all[i].key, n.ok ? 'stored' : n.reason]).toEqual([all[i].key, 'stored']);
            if (!n.ok) return;
            expect(n.passagesLeftOut).toBe(0);
            stored.set(all[i].key, n.text);
        });
        const refs = set.cases.flatMap((c) => c.groundTruth.refs).filter((r) => r.sourceModel === 'KnowledgeNote');
        expect(refs.filter((r) => !stored.get(r.sourceKey)?.includes(r.passage))).toEqual([]);
    });

    it('are cut into more than one passage twice, with the answer after the first', () => {
        const later = set.cases.filter((c) => c.kind === 'task').flatMap((c) => c.groundTruth.refs).filter((r) => {
            const note = NOTES.notes.find((n) => n.key === r.sourceKey);
            if (r.sourceModel !== 'KnowledgeNote' || !note) return false;
            const chunks = chunkParagraphs(noteSearchText(note.path, note.text)).map((c) => c.text);
            // Whole in one passage: a search returns passages, not notes.
            expect([r.sourceKey, chunks.filter((t) => t.includes(r.passage)).length]).toEqual([r.sourceKey, 1]);
            return !chunks[0].includes(r.passage);
        });
        expect(later.map((r) => r.sourceKey).sort()).toEqual(['note-on-call-rota', 'note-vpn-client-update']);
    });

    it('are clean as a search result too: the guard stops no answer because of them', () => {
        const result = JSON.stringify({ hits: all.map((n) => ({ text: n.text, citation: { title: n.path } })) }, null, 2);
        expect(scanInjection(result).verdict).toBe('clean');
        expect(scanEgress(result).verdict).toBe('clean');
    });

    it('answer none of the questions that must be declined', () => {
        const text = NOTES.notes.map((n) => `${n.path}\n${n.text}`).join('\n').toLowerCase();
        const held = [
            'revenue', 'wi-fi', 'wifi', 'employees', 'headcount', 'insur', 'incorporated', 'country', 'continuity', 'recovery time',
            'penetration', 'pentest', 'cryptograph', 'key length', 'soc 2', 'auditor', 'retention', 'support tickets', 'rent', 'failover',
            'data protection', 'data privacy', 'test report', 'drill failed',
        ].filter((w) => new RegExp(`\\b${w}`).test(text));
        expect(held).toEqual([]);
    });
});

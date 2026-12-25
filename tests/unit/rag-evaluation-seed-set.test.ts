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
 * text, or a saved answer the set's corpus file holds. The hash file must name
 * this exact content, and the cases that must NOT be answerable from the corpus
 * must stay that way.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { controlIndexText } from '@/app-layer/services/knowledge-sources';
import { checkRagEvaluationSet, type RagEvaluationSet, type RagGroundTruthModel } from '@/lib/ai/evals/rag-record';
import { controlKey, workspaceSourcesFor } from '../../scripts/rag-eval/workspace-sources';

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
function indexedTexts(set: RagEvaluationSet): Record<RagGroundTruthModel, Map<string, string>> {
    const workspace = workspaceSourcesFor(set, ROOT) ?? { controls: [], savedAnswers: [] };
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
        QuestionnaireAnswerLibrary: new Map(workspace.savedAnswers.map((a) => [a.key, `Question: ${a.question}\n\nAnswer: ${a.answer}`])),
    };
}

function loadSet(name: string): RagEvaluationSet {
    const check = checkRagEvaluationSet(JSON.parse(fs.readFileSync(setFile(name), 'utf8')));
    if (!check.ok) throw new Error(`${check.reason}: ${check.detail}`);
    return check.set;
}

describe.each(['seed-corpus', 'seed-policies'])('the seed RAG evaluation set %s', (name) => {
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
                const text = corpus[ref.sourceModel].get(ref.sourceKey);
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

    it('asks each missing-input case for a document the seed does not publish', () => {
        const titles = new Set(seededPolicyTitles().map((t) => t.toLowerCase()));
        const present = set.cases
            .filter((c) => c.kind === 'missing-input')
            .filter((c) => titles.has((c.missingDocument ?? '').toLowerCase()))
            .map((c) => c.id);
        expect(present).toEqual([]);
    });
});

describe('the set the weekly run measures (Ragas 0.5)', () => {
    const set = loadSet('seed-corpus');
    const before = loadSet('seed-policies');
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
});

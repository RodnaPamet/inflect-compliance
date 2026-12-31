/**
 * Whether a push to `main` made the committed evaluation records stale, and so
 * whether a Ragas measurement is due before the weekly run (Ragas roadmap 3.2,
 * `docs/ai-architecture/ragas.md`). Called by
 * `.github/workflows/rag-eval-on-revision.yml`, which opens an issue saying so
 * when the decision is STALE and does nothing otherwise. It never starts the
 * run: that spends money, so a person does.
 *
 * What a record is ABOUT is three things, and its EVALUATION KEY is a hash of
 * them:
 *
 *   retrieverRevision  the revision the `search_knowledge` mount gate looks
 *                      records up by, from the product's own function under the
 *                      deployment's configuration (the workflow's env, held
 *                      equal to rag-eval.yml's by a test)
 *   setHash            the evaluation set, the gate's other term
 *   corpusHash         the text of the seed policies the answers are drawn
 *                      from, and of the seed controls, saved answers and
 *                      notes beside them (`workspace-sources.ts`). NOT a term
 *                      of the gate: a reworded seed policy
 *                      leaves every record valid about the text it measured,
 *                      but nothing has measured the new text
 *
 * The distractor documents are deliberately not a term: no floor and no gate
 * reads the figure they give, so a change to them waits for the next weekly
 * run. Neither is the judge or the answering model, for the same reason the
 * gate does not key on them.
 *
 * The decision, in order:
 *
 *   CURRENT      a COMPLETE committed record carries this key
 *   ALREADY_RUN  a run measured this key, or was started for it, before,
 *                whatever became of it. Nobody is asked twice to pay for one
 *                key: whoever started a run that failed knows it failed
 *   DAY_SPENT    it is Sunday (the weekly run's day, whose shared cap garak
 *                draws on too), or a Ragas run was already started today (UTC),
 *                other than one that asked no paid model.
 *                At most one share a day; the next weekly run measures it
 *   STALE        none of these: a measurement is due
 *
 * An unreadable record, set or configuration THROWS: the job fails and says
 * nothing about what is due. Reads files only; the caller passes in the list of past runs.
 *
 *   npx tsx scripts/rag-eval/rerun.ts --key              # this tree's key, alone
 *   npx tsx scripts/rag-eval/rerun.ts --runs runs.json   # [{displayTitle, createdAt}], from gh run list
 */
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import { knowledgeRetrieverRevision } from '@/app-layer/services/knowledge-search-revision';
import { deploymentRerankModel, modelOf, resolveEmbeddingRoute, retrieverRevisionKey, type RetrieverRevision } from '@/lib/ai/embeddings';
import { checkRagEvaluationSet, RagEvaluationRecordSchema, type RagEvaluationRecord, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { canonicalJson } from '@/lib/canonical-json';

import { groundTruthKeys, workspaceSourcesFor, type WorkspaceSources } from './workspace-sources';

const ROOT = path.resolve(__dirname, '../..');
const RECORDS_DIR = 'evals/rag/records';
/** The set the weekly run asks. `rag-eval.yml` names the same file (`tests/unit/rag-eval-rerun.test.ts`). */
export const SET_FILE = 'evals/rag/sets/seed-corpus.json';
/** The reviewed fixture the seed writes the template library from; the corpus stage chooses the seed policies out of it. */
const TEMPLATES_FILE = 'prisma/fixtures/policy-templates-imported.json';
/** The fixture the seed writes the control library from; the set's corpus file names its controls by code. */
const CONTROLS_FILE = 'prisma/fixtures/internal-controls.json';

/**
 * The seed corpus of every record written before records stated it (Ragas 3.2):
 * the hash of the fixture as it stood from 2026-06-27 (#1302) to 2026-12-21,
 * which covers both of those records (2026-12-12). Never edited: a corpus
 * change makes those records stale, which is what this is for.
 */
export const CORPUS_HASH_BEFORE_IT_WAS_STATED = 'sha256:b760263ab1523baef3a4bcac928c4e08b2659e4e1194e35eb182831424383a29';

/** The policy slug the product derives from a title (policy.ts `slugify`), to choose a template by its key. */
export function slugOf(title: string): string {
    return title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

const TemplatesFixture = z.object({ templates: z.array(z.object({ title: z.string(), contentText: z.string() })) });

const ControlText = z.object({
    code: z.string(),
    title: z.string(),
    objective: z.string(),
    successCriteria: z.string(),
    testingMethodology: z.string(),
});

const ControlsFixture = z.object({ controls: z.array(ControlText) });

/** What a set asks about beside policies: its corpus files, and the control library its codes are read from. */
export interface WorkspaceText {
    readonly workspace: WorkspaceSources;
    readonly controlsRaw: unknown;
}

/**
 * `sha256:` over the text of every library template a policy key of the set
 * names, then of every control, saved answer and note beside them, asked about
 * or not: each is a candidate for every question. A key or a code that
 * names none is refused. A set over policies alone hashes exactly as it did
 * before a set could ask about anything else, so records over one stay valid.
 */
export function seedCorpusHash(templatesRaw: unknown, set: RagEvaluationSet, beside: WorkspaceText | null = null): string {
    const { templates } = TemplatesFixture.parse(templatesRaw);
    const texts: unknown[] = groundTruthKeys(set, 'Policy').map((key) => {
        const named = templates.filter((t) => slugOf(t.title) === key).map((t) => t.contentText);
        if (named.length === 0) throw new Error(`rag-eval: no library template is named by the source key "${key}"`);
        return { key, texts: named.sort() };
    });
    if (beside) {
        const library = new Map(ControlsFixture.parse(beside.controlsRaw).controls.map((c) => [c.code, c]));
        for (const code of [...beside.workspace.controls].sort()) {
            const control = library.get(code);
            if (!control) throw new Error(`rag-eval: no seed control has the code "${code}"`);
            texts.push({ control });
        }
        texts.push({ savedAnswers: [...beside.workspace.savedAnswers].sort((x, y) => (x.key < y.key ? -1 : 1)) });
        if (beside.workspace.notes) texts.push({ notes: beside.workspace.notes });
    }
    return `sha256:${createHash('sha256').update(canonicalJson(texts), 'utf8').digest('hex')}`;
}

export interface EvaluationSubject {
    readonly retrieverRevision: RetrieverRevision;
    readonly setHash: string;
    readonly corpusHash: string;
}

/** 16 hex characters: what a run is titled with, and what a record is compared by. */
export function evaluationKey(s: EvaluationSubject): string {
    const facts = canonicalJson({ retriever: retrieverRevisionKey(s.retrieverRevision), setHash: s.setHash, corpusHash: s.corpusHash });
    return createHash('sha256').update(facts, 'utf8').digest('hex').slice(0, 16);
}

export function recordEvaluationKey(record: RagEvaluationRecord): string {
    return evaluationKey({
        retrieverRevision: record.retrieverRevision,
        setHash: record.setHash,
        corpusHash: record.corpusHash ?? CORPUS_HASH_BEFORE_IT_WAS_STATED,
    });
}

/**
 * A past run of rag-eval.yml, titled with the key it was started for
 * (`run-name`), or a weekly run's outputs, which the workflow names by the key
 * they measured.
 */
export interface PastRun {
    readonly displayTitle: string;
    readonly createdAt: string;
}

/** How rag-eval.yml titles a run that asked no paid model (`measure: projects`, Islestone module 6.5d): it spent no share. */
const FREE_RUN = ' projects';

export type RerunDecision = 'CURRENT' | 'ALREADY_RUN' | 'DAY_SPENT' | 'STALE';

export function decideRerun(input: {
    readonly key: string;
    readonly records: readonly RagEvaluationRecord[];
    readonly runs: readonly PastRun[];
    readonly now: Date;
}): RerunDecision {
    if (input.records.some((r) => r.status === 'COMPLETE' && recordEvaluationKey(r) === input.key)) return 'CURRENT';
    if (input.runs.some((r) => r.displayTitle.split(/\s+/).includes(input.key))) return 'ALREADY_RUN';
    const today = input.now.toISOString().slice(0, 10);
    const spent = input.runs.filter((r) => !r.displayTitle.endsWith(FREE_RUN));
    if (input.now.getUTCDay() === 0 || spent.some((r) => r.createdAt.slice(0, 10) === today)) return 'DAY_SPENT';
    return 'STALE';
}

const readJson = (root: string, rel: string): unknown => JSON.parse(readFileSync(path.join(root, rel), 'utf-8'));

/** The seed corpus of this tree: what the corpus stage states in its manifest, and so what a record carries. */
export function currentCorpusHash(set: RagEvaluationSet, root = ROOT): string {
    const workspace = workspaceSourcesFor(set, root);
    return seedCorpusHash(readJson(root, TEMPLATES_FILE), set, workspace && { workspace, controlsRaw: readJson(root, CONTROLS_FILE) });
}

/** What this tree would be measured as, under the configuration in the environment. */
export function currentSubject(root = ROOT): EvaluationSubject {
    const set = checkRagEvaluationSet(readJson(root, SET_FILE));
    if (!set.ok) throw new Error(`rag-eval: the set is refused: ${set.reason} ${set.detail}`);
    const route = resolveEmbeddingRoute();
    const parser = deploymentParserRevision();
    const reranker = deploymentRerankModel();
    // A term left out would be a revision nobody runs, and so always "stale".
    if (!route.ok || parser === null || reranker === null) {
        throw new Error('rag-eval: the embedder, the parser and the reranker must all be configured as rag-eval.yml configures them');
    }
    return {
        retrieverRevision: knowledgeRetrieverRevision({ model: modelOf(route.specifier), dimensions: route.dimensions }, parser, reranker),
        setHash: set.hash,
        corpusHash: currentCorpusHash(set.set, root),
    };
}

/** Every committed record. One that does not parse throws: it cannot be ruled out as the current one. */
export function committedRecords(root = ROOT): RagEvaluationRecord[] {
    const dir = path.join(root, RECORDS_DIR);
    return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => {
            const parsed = RagEvaluationRecordSchema.safeParse(JSON.parse(readFileSync(path.join(dir, f), 'utf-8')));
            if (!parsed.success) throw new Error(`rag-eval: ${RECORDS_DIR}/${f} is not a record`);
            return parsed.data;
        });
}

const Runs = z.array(z.object({ displayTitle: z.string(), createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T/) }));

export function main(argv: readonly string[], now = new Date()): number {
    const key = evaluationKey(currentSubject());
    const output = (lines: string) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, lines);
    if (argv[0] === '--key') {
        process.stdout.write(`${key}\n`);
        output(`key=${key}\n`);
        return 0;
    }
    if (argv[0] !== '--runs' || !argv[1]) throw new Error('say --key, or --runs <file of past runs>');
    const runs = Runs.parse(JSON.parse(readFileSync(argv[1], 'utf-8')));
    const decision = decideRerun({ key, records: committedRecords(), runs, now });
    process.stdout.write(`rag-eval: evaluation key ${key}: ${decision}\n`);
    output(`decision=${decision}\nkey=${key}\n`);
    return 0;
}

if (require.main === module) {
    try {
        process.exit(main(process.argv.slice(2)));
    } catch (err) {
        console.error('[rag-eval rerun] FAILED', err instanceof Error ? err.message : err);
        process.exit(1);
    }
}

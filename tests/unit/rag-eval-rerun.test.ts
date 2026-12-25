/**
 * SAY ONCE THAT A RAGAS MEASUREMENT IS DUE WHEN WHAT IT MEASURED CHANGED
 * (Ragas 3.2, docs/ai-architecture/ragas.md; `scripts/rag-eval/rerun.ts` and
 * `.github/workflows/rag-eval-on-revision.yml`). Each run is a paid one, so a
 * person starts it:
 *
 *   1. The key moves with the retriever revision, the set and the seed
 *      policies' text, and with nothing else.
 *   2. The decision is STALE only for a key nothing measured: never while a
 *      COMPLETE record carries it, never after a run of it, never on Sunday (the weekly run's day) or on a
 *      day that already had a run.
 *   3. The workflow computes the key the evaluation would be measured under,
 *      is triggered by every file the key is computed from, and only on STALE
 *      opens one issue a key. It cannot start a run.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as yaml from 'js-yaml';

import { checkRagEvaluationSet, RagEvaluationRecordSchema, ragSetHash, type RagEvaluationRecord, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import {
    committedRecords,
    CORPUS_HASH_BEFORE_IT_WAS_STATED,
    currentCorpusHash,
    currentSubject,
    decideRerun,
    evaluationKey,
    recordEvaluationKey,
    seedCorpusHash,
    SET_FILE,
    slugOf,
    type EvaluationSubject,
    type PastRun,
    type WorkspaceText,
} from '../../scripts/rag-eval/rerun';
import { workspaceSourcesFor } from '../../scripts/rag-eval/workspace-sources';
import { resolveSpecifier, specifiersOf } from '../helpers/client-import-graph';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const json = (rel: string): unknown => JSON.parse(read(rel));

const TEMPLATES_FILE = 'prisma/fixtures/policy-templates-imported.json';
const CONTROLS_FILE = 'prisma/fixtures/internal-controls.json';
const CORPUS_FILES = ['evals/rag/corpus/seed-corpus.json', 'evals/rag/corpus/notes-vault.json'];
function loadSet(name: string): RagEvaluationSet {
    const c = checkRagEvaluationSet(json(`evals/rag/sets/${name}.json`));
    if (!c.ok) throw new Error(`${c.reason}: ${c.detail}`);
    return c.set;
}
/** The set the weekly run measures, and the policies-only one the records committed before it rest on. */
const SET = loadSet('seed-corpus');
const POLICIES_ONLY = loadSet('seed-policies');
const BESIDE: WorkspaceText = { workspace: workspaceSourcesFor(SET, REPO_ROOT)!, controlsRaw: json(CONTROLS_FILE) };
const RECORDS = committedRecords();

const subjectOf = (r: RagEvaluationRecord): EvaluationSubject => ({
    retrieverRevision: r.retrieverRevision,
    setHash: r.setHash,
    corpusHash: r.corpusHash ?? CORPUS_HASH_BEFORE_IT_WAS_STATED,
});

describe('1. the evaluation key', () => {
    const subject = subjectOf(RECORDS[0]);
    const key = evaluationKey(subject);
    const other = `sha256:${'0'.repeat(64)}`;

    it.each<[string, EvaluationSubject]>([
        ['the embedding model', { ...subject, retrieverRevision: { ...subject.retrieverRevision, embeddingModel: 'another/embedder' } }],
        ['the set', { ...subject, setHash: other }],
        ['the seed policies’ text', { ...subject, corpusHash: other }],
    ])('moves with %s', (_what, changed) => {
        expect(evaluationKey(changed)).toMatch(/^[0-9a-f]{16}$/);
        expect(evaluationKey(changed)).not.toBe(key);
    });

    it('does not move with anything a record says besides', () => {
        const record = RECORDS[0];
        expect(recordEvaluationKey({ ...record, ranAt: '2027-01-01T00:00:00.000Z', cases: [], judgeRevision: { ...record.judgeRevision, model: 'another-judge' } })).toBe(key);
    });

    it('the corpus hash is over the policies the set draws on: a reworded one moves it, an unrelated template does not', () => {
        const fixture = json(TEMPLATES_FILE) as { templates: Array<{ title: string; contentText: string }> };
        const used = new Set(SET.cases.flatMap((c) => c.groundTruth.refs.filter((r) => r.sourceModel === 'Policy').map((r) => r.sourceKey)));
        const edit = (hit: (slug: string) => boolean) => {
            const at = fixture.templates.findIndex((t) => hit(slugOf(t.title)));
            expect(at).toBeGreaterThanOrEqual(0);
            return { templates: fixture.templates.map((t, i) => (i === at ? { ...t, contentText: `${t.contentText} Reworded.` } : t)) };
        };
        const before = seedCorpusHash(fixture, SET, BESIDE);
        expect(before).toBe(currentCorpusHash(SET));
        expect(seedCorpusHash(edit((slug) => used.has(slug)), SET, BESIDE)).not.toBe(before);
        expect(seedCorpusHash(edit((slug) => !used.has(slug)), SET, BESIDE)).toBe(before);
        expect(() => seedCorpusHash({ templates: fixture.templates.filter((t) => !used.has(slugOf(t.title))) }, SET, BESIDE)).toThrow(/no library template/);
    });

    it('and over every control, saved answer and note beside them, asked about or not', () => {
        const templates = json(TEMPLATES_FILE);
        const library = json(CONTROLS_FILE) as { controls: Array<{ code: string; objective: string }> };
        const { controls, savedAnswers, notes } = BESIDE.workspace;
        const asked = new Set(SET.cases.flatMap((c) => c.groundTruth.refs.filter((r) => r.sourceModel === 'Control').map((r) => r.sourceKey)));
        const hash = (over: Partial<WorkspaceText>) => seedCorpusHash(templates, SET, { ...BESIDE, ...over });
        const reworded = (code: string) => ({
            controls: library.controls.map((c) => (c.code === code ? { ...c, objective: `${c.objective} Reworded.` } : c)),
        });
        const before = hash({});
        const unasked = controls.find((c) => !asked.has(c.toLowerCase()));
        const unlisted = library.controls.find((c) => !controls.includes(c.code));
        if (!unasked || !unlisted) throw new Error('the corpus lists no control the set does not ask about, or every control there is');
        expect(hash({ controlsRaw: reworded(controls.find((c) => asked.has(c.toLowerCase()))!) })).not.toBe(before);
        expect(hash({ controlsRaw: reworded(unasked) })).not.toBe(before);
        expect(hash({ controlsRaw: reworded(unlisted.code) })).toBe(before);
        const answers = savedAnswers.map((a, i) => (i === savedAnswers.length - 1 ? { ...a, answer: `${a.answer} Reworded.` } : a));
        expect(hash({ workspace: { controls, savedAnswers: answers, notes } })).not.toBe(before);
        const [first, ...rest] = notes!.notes;
        const withNotes = (list: typeof rest) => hash({ workspace: { controls, savedAnswers, notes: { ...notes!, notes: list } } });
        expect(withNotes([{ ...first, text: `${first.text} Reworded.` }, ...rest])).not.toBe(before);
        expect(withNotes(rest)).not.toBe(before);
        // The order they are listed in says nothing about what the corpus holds.
        expect(hash({ workspace: { controls: [...controls].reverse(), savedAnswers: [...savedAnswers].reverse(), notes } })).toBe(before);
        expect(() => hash({ workspace: { controls: [...controls, 'ICN-999'], savedAnswers, notes } })).toThrow(/no seed control has the code "ICN-999"/);
    });

    it('a set over policies alone hashes as it did before a set could ask about anything else', () => {
        expect(workspaceSourcesFor(POLICIES_ONLY, REPO_ROOT)).toBeNull();
        expect(currentCorpusHash(POLICIES_ONLY)).toBe(CORPUS_HASH_BEFORE_IT_WAS_STATED);
        // The labelled triples state the same hash (evals/rag/labels).
        expect(currentCorpusHash(POLICIES_ONLY)).toBe((json('evals/rag/labels/seed-triples.json') as { corpusHash: string }).corpusHash);
    });

    it('a record that does not state its corpus is read as one over the text as it stood then', () => {
        const { corpusHash: _stated, ...silent } = RECORDS[0];
        expect(recordEvaluationKey(silent)).toBe(evaluationKey({ ...subject, corpusHash: CORPUS_HASH_BEFORE_IT_WAS_STATED }));
        expect(recordEvaluationKey({ ...silent, corpusHash: other })).not.toBe(recordEvaluationKey(silent));
    });

    it('a record that cannot be read stops the decision rather than counting as "no record"', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-records-'));
        try {
            fs.mkdirSync(path.join(root, 'evals/rag/records'), { recursive: true });
            fs.writeFileSync(path.join(root, 'evals/rag/records/broken.json'), '{"contract":"another@1"}');
            expect(() => committedRecords(root)).toThrow(/broken\.json is not a record/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('2. the decision', () => {
    const record = RECORDS[0];
    const key = recordEvaluationKey(record);
    const NEW = 'f'.repeat(16);
    const monday = new Date('2026-12-21T12:00:00Z');
    const title = (k = '') => `RAG eval (Ragas, weekly) ${k}`;
    const lastWeek: PastRun = { displayTitle: title(), createdAt: '2026-12-13T00:41:00Z' };
    const decide = (over: Partial<Parameters<typeof decideRerun>[0]>) => decideRerun({ key: NEW, records: [record], runs: [lastWeek], now: monday, ...over });

    it('CURRENT while a complete record carries the key, whatever else is true', () => {
        expect(decide({ key, runs: [] })).toBe('CURRENT');
        expect(decide({ key, runs: [{ displayTitle: title(key), createdAt: monday.toISOString() }] })).toBe('CURRENT');
    });

    it('a record the budget cut short does not make the key current', () => {
        const cut = RagEvaluationRecordSchema.parse({ ...record, status: 'BUDGET_EXHAUSTED' });
        expect(decide({ key, records: [cut] })).toBe('STALE');
    });

    it('STALE for a key nothing measured, with no run today', () => {
        expect(decide({})).toBe('STALE');
        expect(decide({ records: [] })).toBe('STALE');
    });

    it('ALREADY_RUN once a run was started for the key, on any later day', () => {
        expect(decide({ runs: [lastWeek, { displayTitle: title(NEW), createdAt: '2026-12-15T09:00:00Z' }] })).toBe('ALREADY_RUN');
        // Another key's run is not this one's.
        expect(decide({ runs: [{ displayTitle: title('e'.repeat(16)), createdAt: '2026-12-15T09:00:00Z' }] })).toBe('STALE');
    });

    it('DAY_SPENT on Sunday, and on a day that already had any Ragas run', () => {
        expect(decide({ now: new Date('2026-12-20T12:00:00Z') })).toBe('DAY_SPENT');
        expect(decide({ runs: [{ displayTitle: title(), createdAt: '2026-12-21T00:10:00Z' }] })).toBe('DAY_SPENT');
        expect(decide({ runs: [{ displayTitle: title('e'.repeat(16)), createdAt: '2026-12-21T08:00:00Z' }] })).toBe('DAY_SPENT');
    });

    it('a run about the projects’ texts spends the day only where it asked a paid model', () => {
        expect(decide({ runs: [{ displayTitle: title('projects'), createdAt: '2026-12-21T08:00:00Z' }] })).toBe('STALE');
        expect(decide({ runs: [{ displayTitle: title('projects-judged'), createdAt: '2026-12-21T08:00:00Z' }] })).toBe('DAY_SPENT');
    });
});

describe('3. the workflow', () => {
    interface Step {
        name?: string;
        id?: string;
        if?: string;
        env?: Record<string, string>;
        run?: string;
        uses?: string;
        with?: Record<string, string>;
    }
    interface Workflow {
        'run-name'?: string;
        on: { push?: { branches: string[]; paths: string[] }; workflow_dispatch?: { inputs: Record<string, unknown> } };
        permissions: Record<string, string>;
        jobs: Record<string, { if?: string; env: Record<string, string>; outputs?: Record<string, string>; permissions?: Record<string, string>; steps: Step[] }>;
    }
    const RERUN = '.github/workflows/rag-eval-on-revision.yml';
    const rerun = yaml.load(read(RERUN)) as Workflow;
    const evaluation = yaml.load(read('.github/workflows/rag-eval.yml')) as Workflow;
    const job = rerun.jobs.decide;

    /** What the evaluation measures under: its job env, and what its steps add for later ones. */
    const measuredEnv = (() => {
        const e = evaluation.jobs['rag-eval'];
        const added = e.steps.flatMap((s) => [...(s.run ?? '').matchAll(/echo "([A-Z_]+)=([^"]*)" >> "\$GITHUB_ENV"/g)].map((m) => [m[1], m[2]]));
        return { ...e.env, ...(Object.fromEntries(added) as Record<string, string>) };
    })();
    const isConfiguration = (name: string) => /^(AI_EMBED|AI_RERANK|DOC_PARSER)_/.test(name);

    it('computes the key under exactly the configuration the evaluation is measured with', () => {
        const configuration = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([k]) => isConfiguration(k)));
        expect(Object.keys(configuration(job.env)).length).toBeGreaterThanOrEqual(8);
        expect(configuration(job.env)).toEqual(configuration(measuredEnv));
    });

    describe('under that configuration', () => {
        const before = { ...process.env };
        beforeEach(() => {
            for (const [k, v] of Object.entries(job.env)) process.env[k] = v;
        });
        afterEach(() => {
            process.env = { ...before };
        });

        it('this tree’s subject is the one the evaluation set and the seed policies give', () => {
            const s = currentSubject();
            expect(s.setHash).toBe(ragSetHash(SET));
            expect(s.corpusHash).toBe(currentCorpusHash(SET));
            expect(s.retrieverRevision).toMatchObject({ embeddingModel: job.env.AI_EMBED_LOCAL_MODEL });
            // The reranker and the parser are terms of the revision here.
            expect(JSON.stringify(s.retrieverRevision)).toContain(job.env.AI_RERANK_LOCAL_MODEL);
        });

        it.each(['AI_EMBED_LOCAL_BASE_URL', 'AI_RERANK_LOCAL_BASE_URL', 'DOC_PARSER_BASE_URL'])('without %s there is no key: a revision nobody runs would always be stale', (name) => {
            delete process.env[name];
            expect(() => currentSubject()).toThrow();
        });
    });

    // ── What triggers it ──
    const paths = rerun.on.push!.paths;
    const covered = (rel: string) => paths.some((p) => (p.endsWith('/**') ? rel.startsWith(p.slice(0, -2)) : rel === p));

    /**
     * Modules the script loads that decide no term of the key, so a push that
     * changes only them starts nothing. Listed one by one: a new import is
     * covered by the filter or gets its reason here.
     */
    const NOT_A_TERM: Record<string, string> = {
        'src/env.ts': 'reads the configuration; the workflow states the values themselves',
        'src/lib/ai/evals/rag-record.ts': 'reads the set and the records; one that moved the set’s hash would refuse the committed records, which the gate’s tests catch',
        'src/lib/ai/in-deployment-service.ts': 'the transport to a service this job never contacts',
        'src/lib/canonical-json.ts': 'the serialisation under every hash; its own tests pin its bytes',
        'src/lib/observability/index.ts': 'logging and metrics',
        'src/lib/observability/logger.ts': 'logging',
    };

    it('is triggered on main by every file the key is computed from', () => {
        expect(rerun.on.push!.branches).toEqual(['main']);
        const reached = new Set<string>();
        const queue = [path.join(REPO_ROOT, 'scripts/rag-eval/rerun.ts')];
        while (queue.length > 0) {
            const file = queue.pop()!;
            const rel = repoRelative(file);
            if (reached.has(rel) || rel.startsWith('node_modules/')) continue;
            reached.add(rel);
            // A file outside the key is not followed: what it imports is outside too.
            if (rel in NOT_A_TERM) continue;
            for (const spec of specifiersOf(file)) {
                const target = resolveSpecifier(spec, file);
                if (target) queue.push(target);
            }
        }
        expect(reached.size).toBeGreaterThan(10);
        expect([...reached].filter((rel) => !covered(rel) && !(rel in NOT_A_TERM)).sort()).toEqual([]);
        // No reason outlives its import.
        expect(Object.keys(NOT_A_TERM).filter((rel) => !reached.has(rel))).toEqual([]);
        for (const data of [SET_FILE, ...CORPUS_FILES, TEMPLATES_FILE, CONTROLS_FILE, RERUN, '.github/workflows/rag-eval.yml']) expect([data, covered(data)]).toEqual([data, true]);
    });

    it('every step of the evaluation is given the set the key is computed from, on the runner and in the judge’s image', () => {
        const script = evaluation.jobs['rag-eval'].steps.map((s) => s.run ?? '').join('\n');
        const given = [...script.matchAll(/--set (\S+)/g)].map((m) => m[1]);
        // corpus, probe, its check, answer twice, judge, noise, check twice; and of the projects' texts their similarities and their corpus.
        expect(given).toHaveLength(11);
        // One name for the job, which is this set's except in a dispatch that asks for the projects' (its guard works the choice out).
        const name = path.basename(SET_FILE, '.json');
        expect(evaluation.jobs['rag-eval'].env.RAG_EVAL_SET).toBe(`\${{ startsWith(inputs.measure, 'projects') && 'projects' || '${name}' }}`);
        expect(new Set(given.map((g) => g.replace('${RAG_EVAL_SET}', name)))).toEqual(new Set([`"${SET_FILE}"`, `"/sets/${path.basename(SET_FILE)}"`]));
        expect(script.match(/evals\/rag\/sets:\/sets:ro/g)).toHaveLength(2);
    });

    it('names only files that exist, and none that every merge touches', () => {
        const tracked = repoFiles().map(repoRelative);
        for (const p of paths) expect([p, tracked.some((f) => (p.endsWith('/**') ? f.startsWith(p.slice(0, -2)) : f === p))]).toEqual([p, true]);
        // The release commit and a committed record must not start it.
        for (const rel of ['package.json', 'CHANGELOG.md', 'evals/rag/records/efd7c2a61dac7f27.json']) expect(covered(rel)).toBe(false);
    });

    // ── What it may do ──
    it('holds no model key, may not start a run, and speaks only on STALE', () => {
        const secrets = [...read(RERUN).matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
        expect(new Set(secrets)).toEqual(new Set(['GITHUB_TOKEN']));
        // Dispatching a workflow needs `actions: write`.
        expect(rerun.permissions).toEqual({ contents: 'read', actions: 'read' });
        expect(job).not.toHaveProperty('permissions');
        const writes = (steps: typeof job.steps) => steps.filter((s) => /gh issue (create|comment|edit)/.test(s.run ?? ''));
        expect(writes(job.steps)).toEqual([]);
        // The issue is a job of its own, given the decision and the key and nothing else.
        const { issue } = rerun.jobs;
        expect(writes(issue.steps)).toHaveLength(1);
        expect(issue.permissions).toEqual({ issues: 'write' });
        expect(issue.if).toBe("needs.decide.outputs.decision == 'STALE'");
        expect(job.outputs).toEqual({
            decision: '${{ steps.decide.outputs.decision }}',
            key: '${{ steps.decide.outputs.key }}',
        });
        expect(writes(issue.steps)[0].env!.KEY).toBe('${{ needs.decide.outputs.key }}');
    });

    // ── The two steps, run with a stand-in `gh` and `npx` ──
    const KEY = 'abcdef0123456789';
    const HAVE_TOOLS = ['bash', 'jq'].every((bin) => spawnSync(bin, ['--version']).status === 0);
    if (process.env.CI) it('has bash and jq to run the steps with', () => expect(HAVE_TOOLS).toBe(true));
    const run = HAVE_TOOLS ? it : it.skip;

    /** Runs one step; `gh` answers each subcommand from `gh`, `npx` prints the key and keeps the runs file it is given. */
    function runStep(script: string, gh: { runs?: unknown; artifacts?: unknown; issues?: unknown } = {}) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-rerun-'));
        try {
            fs.mkdirSync(path.join(dir, 'bin'));
            const program = (name: string, lines: string[]) =>
                fs.writeFileSync(path.join(dir, 'bin', name), ['#!/usr/bin/env bash', ...lines].join('\n'), { mode: 0o755 });
            fs.writeFileSync(path.join(dir, 'runs-answer'), JSON.stringify(gh.runs ?? []));
            fs.writeFileSync(path.join(dir, 'artifacts-answer'), JSON.stringify(gh.artifacts ?? { artifacts: [] }));
            fs.writeFileSync(path.join(dir, 'issues-answer'), JSON.stringify(gh.issues ?? []));
            program('gh', [
                // One line a call; a created issue's body goes to its own file.
                `if [ "$1 $2" = "issue create" ]; then printf '%s' "$6" > "${dir}/body"; printf '%s\\n' "issue create $4" >> "${dir}/gh-calls"; exit 0; fi`,
                `printf '%s\\n' "$*" >> "${dir}/gh-calls"`,
                `case "$1 $2" in`,
                `  "run list") cat "${dir}/runs-answer";;`,
                `  "issue list") jq -r "\${10}" "${dir}/issues-answer";;`,
                `  api*) jq "$4" "${dir}/artifacts-answer";;`,
                `esac`,
            ]);
            program('npx', [`case "$3" in --key) echo ${KEY};; --runs) cp "$4" "${dir}/runs-given"; echo decided;; esac`]);
            const res = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
                encoding: 'utf8',
                env: { NODE_ENV: 'test', PATH: `${dir}/bin:${process.env.PATH}`, KEY, RUNNER_TEMP: dir, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'c0ffee', GITHUB_STEP_SUMMARY: path.join(dir, 'summary') },
            });
            expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: '' });
            const given = path.join(dir, 'runs-given');
            return {
                calls: fs.readFileSync(path.join(dir, 'gh-calls'), 'utf8').trim().split('\n'),
                body: fs.existsSync(path.join(dir, 'body')) ? fs.readFileSync(path.join(dir, 'body'), 'utf8') : null,
                runs: fs.existsSync(given) ? (JSON.parse(fs.readFileSync(given, 'utf8')) as PastRun[]) : null,
            };
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
    const later = new Date('2026-12-21T12:00:00Z');

    const say = rerun.jobs.issue.steps.find((s) => /gh issue create/.test(s.run ?? ''))!;
    const TITLE = `Ragas measurement due: ${KEY}`;

    run('opens one issue a key, and none while one stands, open or closed', () => {
        const first = runStep(say.run!, { issues: [{ number: 7, title: 'Ragas measurement due: 0000000000000000' }] });
        expect(first.calls).toHaveLength(2);
        expect(first.calls[0]).toContain('issue list --state all ');
        expect(first.calls[1]).toBe(`issue create ${TITLE}`);
        const again = runStep(say.run!, { issues: [{ number: 8, title: TITLE }] });
        expect(again.calls).toHaveLength(1);
        expect(again.body).toBeNull();
    });

    run('the run its issue asks a person for carries the key in its title, where the next decision looks for it', () => {
        const body = runStep(say.run!).body!;
        expect(body.split('\n')).toContain(`gh workflow run rag-eval.yml --ref main -f evaluation_key=${KEY}`);
        expect(Object.keys(evaluation.on.workflow_dispatch!.inputs)).toContain('evaluation_key');
        const titled = evaluation['run-name']!.replace("${{ startsWith(inputs.measure, 'projects') && inputs.measure || inputs.evaluation_key }}", KEY);
        expect(titled).not.toBe(evaluation['run-name']);
        const { runs } = runStep(job.steps.find((s) => s.id === 'decide')!.run!, { runs: [{ displayTitle: titled, createdAt: '2026-12-15T09:00:00Z' }] });
        expect(decideRerun({ key: KEY, records: [], runs: runs!, now: later })).toBe('ALREADY_RUN');
    });

    run('a weekly run is found by the name of its outputs, which carry the key it measured', () => {
        const evalSteps = evaluation.jobs['rag-eval'].steps;
        const subject = evalSteps.find((s) => s.id === 'subject')!;
        expect(subject.run).toBe('npx tsx scripts/rag-eval/rerun.ts --key');
        const upload = evalSteps.find((s) => /^actions\/upload-artifact@/.test(s.uses ?? ''))!;
        const name = upload.with!.name.replace(/\$\{\{ steps\.subject\.outputs\.key \|\| .+ \}\}/, KEY);
        expect(name).toBe(`rag-eval-nightly-${KEY}`);
        const { calls, runs } = runStep(job.steps.find((s) => s.id === 'decide')!.run!, {
            runs: [{ displayTitle: 'RAG eval (Ragas, weekly)', createdAt: '2026-12-13T00:41:00Z' }],
            artifacts: { artifacts: [{ name, created_at: '2026-12-13T02:00:00Z' }] },
        });
        expect(calls.some((c) => c.includes(`name=${name} `))).toBe(true);
        expect(runs).toHaveLength(2);
        expect(decideRerun({ key: KEY, records: [], runs: runs!, now: later })).toBe('ALREADY_RUN');
        // The same week without its outputs' name would have paid again.
        expect(decideRerun({ key: KEY, records: [], runs: runs!.slice(0, 1), now: later })).toBe('STALE');
    });
});

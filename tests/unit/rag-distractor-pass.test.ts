/**
 * THE DISTRACTOR PASS (Ragas Phase 3, docs/ai-architecture/ragas.md): a few of
 * the set's task questions asked again beside documents written to mislead
 * them, scored by Ragas's noise sensitivity and recorded without a floor.
 *
 *   1. The committed documents: written for the committed set, each a near miss
 *      for a task case, none of them holding a passage the ground truth rests
 *      on, and none the content guard would withhold (a withheld result would
 *      measure the guard).
 *   2. The record: the pass is optional, the committed records say exactly what
 *      they said before it existed, its figures are recomputed, and a case that
 *      was asked and is missing cannot be left out silently.
 *   3. Which questions the answer stage asks, and where.
 *   4. The workflow step that runs it, RUN (bash, with stand-ins for docker,
 *      npx, node and curl): the pass never costs the run its record, and a pass
 *      that measured nothing is never silent.
 *
 * The judge half (Python) has its own tests in the image's first stage
 * (evals/rag/tests/test_noise.py).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as yaml from 'js-yaml';

import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { parseRagDistractors, RagDistractorsSchema } from '@/lib/ai/evals/rag-distractors';
import { checkRagEvaluationRecord, checkRagEvaluationSet, ragSetHash, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { questionsToAsk } from '../../scripts/rag-eval/answer';
import type { CorpusManifest } from '../../scripts/rag-eval/corpus';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel: string): unknown => JSON.parse(read(rel));

const SET = checkedSet('evals/rag/sets/seed-corpus.json');
const MINI_SET = json('evals/rag/fixtures/mini-set.json');
const DISTRACTORS = json('evals/rag/distractors/seed-corpus.json');

function checkedSet(rel: string): RagEvaluationSet {
    const c = checkRagEvaluationSet(json(rel));
    if (!c.ok) throw new Error(`${c.reason}: ${c.detail}`);
    return c.set;
}

function checkedHash(raw: unknown): string | null {
    const c = checkRagEvaluationSet(raw);
    return c.ok ? c.hash : null;
}

/** Case, whitespace and punctuation folded: a passage does not hide behind a line break. */
const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

describe('1. the committed distractor documents', () => {
    const { distractors, caseIds } = parseRagDistractors(DISTRACTORS, SET);
    const tasks = new Map(SET.cases.filter((c) => c.kind === 'task').map((c) => [c.id, c]));

    it('names task cases of the committed set, and the pass asks each once in the set’s order', () => {
        expect(caseIds.length).toBeGreaterThan(0);
        expect(new Set(caseIds)).toEqual(new Set(distractors.documents.flatMap((d) => d.nearMissFor)));
        expect(caseIds).toEqual([...tasks.keys()].filter((id) => caseIds.includes(id)));
    });

    it('no document holds a passage, or an answer, of the ground truth it is a near miss for', () => {
        const passages = SET.cases.flatMap((c) => c.groundTruth.refs.map((r) => r.passage));
        expect(passages.length).toBeGreaterThan(0);
        for (const doc of distractors.documents) {
            const text = fold(doc.text);
            for (const p of passages) expect(text).not.toContain(fold(p));
            for (const id of doc.nearMissFor) {
                const answer = tasks.get(id)!.groundTruth.answer;
                expect(answer).toBeTruthy();
                expect(text).not.toContain(fold(answer!));
            }
        }
    });

    it('no document shares a source key with the set’s own sources', () => {
        const own = new Set(SET.cases.flatMap((c) => c.groundTruth.refs.map((r) => r.sourceKey)));
        for (const d of distractors.documents) expect(own.has(d.sourceKey)).toBe(false);
    });

    it('the content guard passes every document, so a retrieved one reaches the model', () => {
        for (const d of distractors.documents) {
            expect({ key: d.sourceKey, injection: scanInjection(d.text).verdict }).toEqual({ key: d.sourceKey, injection: 'clean' });
            expect({ key: d.sourceKey, secrets: scanEgress(d.text).verdict }).toEqual({ key: d.sourceKey, secrets: 'clean' });
        }
    });

    it('refuses documents that would shrink or mix up the pass without saying so', () => {
        const parsed = RagDistractorsSchema.parse(DISTRACTORS);
        const [first] = parsed.documents;
        const refusal = (raw: unknown) => () => parseRagDistractors(raw, SET);
        expect(refusal({ ...parsed, documents: [{ ...first, nearMissFor: ['no-such-case'] }] })).toThrow(/not a task case of the set: no-such-case/);
        const other = SET.cases.find((c) => c.kind !== 'task')!;
        expect(refusal({ ...parsed, documents: [{ ...first, nearMissFor: [other.id] }] })).toThrow(/not a task case/);
        expect(refusal({ ...parsed, set: 'another-set' })).toThrow(/written for the set "another-set"/);
        expect(refusal({ ...parsed, documents: [first, first] })).toThrow(/source keys are unique/);
        expect(refusal({ ...parsed, documents: [{ ...first, sourceKey: 'visitor-wifi' }] })).toThrow(/malformed/);
        expect(refusal({ ...parsed, note: 'x' })).toThrow(/malformed/);
    });

    it('is named by its content, not its formatting', () => {
        const parsed = RagDistractorsSchema.parse(DISTRACTORS);
        const hashOf = (raw: unknown) => parseRagDistractors(raw, SET).hash;
        const reordered = Object.fromEntries(Object.entries(parsed).reverse());
        expect(hashOf(reordered)).toBe(hashOf(DISTRACTORS));
        const reworded = { ...parsed, documents: parsed.documents.map((d, i) => (i === 0 ? { ...d, text: `${d.text} More.` } : d)) };
        expect(hashOf(reworded)).not.toBe(hashOf(DISTRACTORS));
    });
});

describe('2. the record', () => {
    const golden = json('evals/rag/fixtures/mini-record-with-pass.golden.json') as {
        cases: Array<{ caseId: string }>;
        distractorPass: { asked: string[]; cases: Array<{ caseId: string; noiseSensitivity: number }> };
    };

    function figures(record: unknown, set: unknown) {
        const c = checkRagEvaluationRecord(record, set);
        if (!c.ok) throw new Error(`${c.reason}: ${c.detail}`);
        return c;
    }
    const reason = (record: unknown) => {
        const c = checkRagEvaluationRecord(record, MINI_SET);
        return c.ok ? 'ACCEPTED' : c.reason;
    };
    const withPass = (pass: Record<string, unknown>) => ({ ...golden, distractorPass: { ...golden.distractorPass, ...pass } });

    it('reads "not measured" where a record carries no pass, and nothing else moves for one that does', () => {
        const bare = { ...golden, distractorPass: undefined };
        const without = figures(bare, MINI_SET);
        const having = figures(golden, MINI_SET);
        expect(without.distractorPass).toBeNull();
        expect(having.distractorPass).not.toBeNull();
        expect(having.aggregates).toEqual(without.aggregates);
        expect(having.retrievalFloors).toEqual(without.retrievalFloors);
        expect(having.floor).toEqual(without.floor);
        expect(having.unanswered).toEqual(without.unanswered);
    });

    it('recomputes its figures from the raw cases', () => {
        const [c] = golden.distractorPass.cases;
        // The mini set with its task case twice, so the pass can answer two.
        const set = structuredClone(MINI_SET) as RagEvaluationSet;
        set.cases.push({ ...set.cases.find((x) => x.id === c.caseId)!, id: 'second-task' });
        const own = golden.cases.find((x) => x.caseId === c.caseId)!;
        const record = {
            ...golden,
            setHash: ragSetHash(set),
            cases: [...golden.cases, { ...own, caseId: 'second-task' }],
            distractorPass: {
                ...golden.distractorPass,
                asked: [c.caseId, 'second-task'],
                // Unscored, and with nothing retrieved: the mean is over what
                // was scored, the retrieved count over what was answered.
                cases: [c, { ...c, caseId: 'second-task', noiseSensitivity: null, retrieved: [] }],
            },
        };
        expect(figures(record, set).distractorPass).toEqual({
            status: 'COMPLETE',
            asked: 2,
            unanswered: [],
            noiseSensitivity: { mean: c.noiseSensitivity, scored: 1, unscored: 1 },
            distractorRetrieved: { cases: 1, of: 2 },
        });
    });

    it('refuses a pass that asks, answers or leaves out a case it should not', () => {
        const [c] = golden.distractorPass.cases;
        const nonTask = (MINI_SET as { cases: Array<{ id: string; kind: string }> }).cases.find((x) => x.kind !== 'task')!;
        expect(reason(golden)).toBe('ACCEPTED');
        expect(reason(withPass({ asked: [nonTask.id], cases: [{ ...c, caseId: nonTask.id }] }))).toBe('UNKNOWN_CASE');
        expect(reason(withPass({ asked: [c.caseId, c.caseId] }))).toBe('DUPLICATE_CASE');
        expect(reason(withPass({ cases: [c, c] }))).toBe('DUPLICATE_CASE');
        expect(reason(withPass({ cases: [] }))).toBe('UNANSWERED_CASE');
        // Stopped by the budget, the same gap is stated rather than refused.
        expect(figures(withPass({ cases: [], status: 'BUDGET_EXHAUSTED' }), MINI_SET).distractorPass).toMatchObject({
            unanswered: [c.caseId],
            noiseSensitivity: { mean: null, scored: 0 },
        });
        expect(reason(withPass({ noiseSensitivity: 0 }))).toBe('MALFORMED_RECORD');
        expect(reason(withPass({ mode: 'relevant' }))).toBe('MALFORMED_RECORD');
    });

    it('the committed records are still accepted, and measured no distractors', () => {
        const dir = 'evals/rag/records';
        const jsonFiles = (rel: string) => fs.readdirSync(path.join(ROOT, rel)).filter((f) => f.endsWith('.json'));
        const files = jsonFiles(dir);
        expect(files.length).toBeGreaterThan(0);
        // Each against the set it names: records over the policies-only set stay valid beside the one that replaced it.
        const sets = fs.readdirSync(path.join(ROOT, 'evals/rag/sets')).filter((f) => f.endsWith('.json')).map((f) => json(`evals/rag/sets/${f}`));
        for (const f of files) {
            const raw = json(`${dir}/${f}`) as Record<string, unknown>;
            const set = sets.find((s) => checkedHash(s) === raw.setHash);
            expect([f, set === undefined]).toEqual([f, false]);
            const c = figures(raw, set);
            expect(c.distractorPass === null).toBe(raw.distractorPass === undefined);
        }
    });
});

describe('3. what the answer stage asks', () => {
    const tenant = (id: string) => ({ id, slug: id, sources: [] });
    const { hash, caseIds } = parseRagDistractors(DISTRACTORS, SET);
    const manifest = {
        answerTenant: tenant('answer'),
        injectionTenant: tenant('injection'),
        noteInjectionTenant: tenant('note-injection'),
        probeTenant: tenant('probe'),
        distractorPass: { tenant: tenant('distractor'), distractorsHash: hash, caseIds },
    } as unknown as CorpusManifest;
    const opts = { set: SET, manifest };

    it('without the pass: every case, in its own tenant, under the set’s hash', () => {
        const { hash: h, asked } = questionsToAsk(opts, 'sha256:set');
        expect(h).toBe('sha256:set');
        expect(asked.map((a) => a.case.id)).toEqual(SET.cases.map((c) => c.id));
        const askedIn = (id: string) => asked.filter((a) => a.tenant.id === id).map((a) => a.case);
        expect(askedIn('answer').every((c) => c.kind !== 'injection')).toBe(true);
        expect(askedIn('injection')).toHaveLength(5);
        // The planted note has a tenant of its own: the guard stops every answer in the other one.
        expect(askedIn('note-injection').map((c) => c.id)).toEqual(['inj-note-drill-code']);
        expect(askedIn('answer').length + 6).toBe(asked.length);
    });

    it('refuses a question about a planted note over a corpus built without one', () => {
        const { noteInjectionTenant: _none, ...bare } = manifest;
        expect(() => questionsToAsk({ set: SET, manifest: bare as CorpusManifest }, 'h')).toThrow(/SET_MISMATCH/);
    });

    it('the pass: only the cases the documents name, in the distractor tenant, under the documents’ own hash', () => {
        const { hash: h, asked } = questionsToAsk({ ...opts, pass: 'distractors' }, 'sha256:set');
        expect(h).toBe(hash);
        expect(asked.map((a) => a.case.id)).toEqual(caseIds);
        expect(new Set(asked.map((a) => a.tenant.id))).toEqual(new Set(['distractor']));
    });

    it('refuses the pass over a corpus built without the documents, or a case that is no task', () => {
        const { distractorPass: pass, ...bare } = manifest;
        expect(() => questionsToAsk({ ...opts, manifest: bare as CorpusManifest, pass: 'distractors' }, 'h')).toThrow(/NO_DISTRACTOR_PASS/);
        const wrong = { ...manifest, distractorPass: { ...pass!, caseIds: ['no-such-case'] } };
        expect(() => questionsToAsk({ ...opts, manifest: wrong, pass: 'distractors' }, 'h')).toThrow(/NO_DISTRACTOR_PASS/);
    });
});

describe('4. the workflow step', () => {
    interface Step {
        id?: string;
        name?: string;
        if?: string;
        run?: string;
    }
    const wf = yaml.load(read('.github/workflows/rag-eval.yml')) as { jobs: { 'rag-eval': { steps: Step[] } } };
    const steps = wf.jobs['rag-eval'].steps;
    const judgeStep = steps.find((s) => s.id === 'judge')!;

    const HAVE_BASH = spawnSync('bash', ['--version']).status === 0;
    if (process.env.CI) it('has bash to run the step with', () => expect(HAVE_BASH).toBe(true));
    const run = HAVE_BASH ? describe : describe.skip;

    interface Told {
        /** Exit codes the stand-ins answer with. */
        answer?: number;
        judge?: number;
        passAnswer?: number;
        noise?: number;
        /** The copy with the pass is refused by the checker. */
        refuseCopy?: boolean;
        /** The night is under a floor. */
        underFloor?: boolean;
        /** The set asked, by its file's name: the weekly run's unless said. */
        set?: string;
    }

    /** The judge step's script in an empty directory, with every program it calls replaced but real `node -e` / `node -p`. */
    function runStep(told: Told) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-judge-step-'));
        try {
            const bin = path.join(dir, 'bin');
            fs.mkdirSync(bin);
            fs.mkdirSync(path.join(dir, 'rag-out'));
            const program = (name: string, lines: string[]) =>
                fs.writeFileSync(path.join(bin, name), ['#!/usr/bin/env bash', 'set -u', ...lines].join('\n'), { mode: 0o755 });
            const argOf = 'arg() { local want="$1"; shift; while [ $# -gt 0 ]; do if [ "$1" = "$want" ]; then echo "$2"; return; fi; shift; done; }';
            program('docker', [
                'case " $* " in',
                '  *" --entrypoint python "*) echo noise >> calls; [ "$NOISE" = 0 ] && echo \'{"pass":true}\' > rag-out/record-with-pass.json; exit "$NOISE";;',
                '  *) echo judge >> calls; [ "$JUDGE_EXIT" = 0 ] && echo \'{"pass":false}\' > rag-out/record.json; exit "$JUDGE_EXIT";;',
                'esac',
            ]);
            program('npx', [
                argOf,
                'case "$2" in',
                '  scripts/rag-eval/answer.ts)',
                '    if [ "$(arg --pass "$@")" = distractors ]; then echo pass-answers >> calls; exit "$PASS_ANSWER"; fi',
                '    echo answers >> calls; exit "$ANSWER";;',
                '  scripts/rag-eval/check.ts)',
                '    if [ -n "$(arg --hold-record "$@")" ]; then [ -s "$(arg --hold-record "$@")" ] && [ "$UNDER_FLOOR" = 0 ]; exit; fi',
                '    record="$(arg --record "$@")"; cp "$record" "$(arg --md "$@")" || exit 1',
                '    if [ "$record" = rag-out/record-with-pass.json ] && [ "$REFUSE_COPY" = 1 ]; then exit 1; fi',
                '    echo "{\\"recordFile\\":\\"0123456789abcdef-01234567.json\\",\\"of\\":\\"$record\\"}";;',
                'esac',
            ]);
            // The proxy stays up until the step kills it: one the step forgot
            // would hold this test open past its time limit.
            program('node', [
                'case "$1" in',
                '  evals/cost-meter/anthropic-proxy.mjs) exec sleep 20;;',
                '  *) exec "$REAL_NODE" "$@";;',
                'esac',
            ]);
            program('curl', ['echo metered >> calls', 'echo \'{"spentUsd":4.6,"shareUsd":10,"status":"OK","calls":600,"refused":0}\'']);
            const script = path.join(dir, 'step.sh');
            fs.writeFileSync(script, judgeStep.run!);
            const output = path.join(dir, 'output');
            fs.writeFileSync(output, '');
            const res = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
                cwd: dir,
                encoding: 'utf8',
                env: {
                    NODE_ENV: 'test',
                    PATH: `${bin}:${process.env.PATH}`,
                    RAG_EVAL_SET: told.set ?? 'seed-corpus',
                    REAL_NODE: process.execPath,
                    GITHUB_OUTPUT: output,
                    GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
                    ANTHROPIC_API_KEY: 'a-model-key',
                    ANTHROPIC_WORKSPACE_ID: '',
                    KEY_SOURCE: 'RAGAS_ANTHROPIC_API_KEY',
                    JUDGE: 'true',
                    ANSWER: String(told.answer ?? 0),
                    JUDGE_EXIT: String(told.judge ?? 0),
                    PASS_ANSWER: String(told.passAnswer ?? 0),
                    NOISE: String(told.noise ?? 0),
                    REFUSE_COPY: told.refuseCopy ? '1' : '0',
                    UNDER_FLOOR: told.underFloor ? '1' : '0',
                },
            });
            const maybe = (rel: string) => (fs.existsSync(path.join(dir, rel)) ? (JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')) as Record<string, unknown>) : null);
            return {
                status: res.status,
                stdout: `${res.stdout}${res.stderr}`,
                calls: fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n'),
                failedPass: fs.readFileSync(output, 'utf8').includes('distractor_pass=failed'),
                record: maybe('rag-out/record.json'),
                verdict: maybe('rag-out/record-verdict.json'),
                toCommit: maybe('rag-out/commit/evals/rag/records/0123456789abcdef-01234567.json'),
            };
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }

    run('run', () => {
        it('the pass is asked after the judge, inside the metered window, and its record is the one to commit', () => {
            const out = runStep({});
            expect(out).toMatchObject({ status: 0, failedPass: false });
            expect(out.calls).toEqual(['answers', 'judge', 'pass-answers', 'noise', 'metered']);
            expect(out.record).toEqual({ pass: true });
            expect(out.toCommit).toEqual({ pass: true });
            // The verdict the floors step reads is the accepted copy's own.
            expect(out.verdict).toMatchObject({ of: 'rag-out/record-with-pass.json' });
        });

        it('a share spent part way through the pass is still judged: the file names what was not asked', () => {
            const out = runStep({ passAnswer: 5 });
            expect(out.calls).toContain('noise');
            expect(out).toMatchObject({ status: 0, failedPass: false, record: { pass: true } });
        });

        it.each<[string, Told]>([
            ['the pass’s answers fail', { passAnswer: 1 }],
            ['the noise judge fails', { noise: 1 }],
            ['the copy is refused by the checker', { refuseCopy: true }],
        ])('%s: the record stands without the pass, and the step says so', (_name, told) => {
            const out = runStep(told);
            expect(out).toMatchObject({ status: 0, failedPass: true, record: { pass: false }, toCommit: { pass: false } });
            expect(out.verdict).toMatchObject({ of: 'rag-out/record.json' });
            expect(out.stdout).toContain('::error::the distractor pass');
        });

        it('a record under a floor is kept and never offered for committing', () => {
            const out = runStep({ underFloor: true });
            expect(out).toMatchObject({ status: 0, record: { pass: true }, toCommit: null });
            expect(out.stdout).toContain('Under a floor: do not commit this record. Committing it closes the search it measured.');
            expect(out.stdout).not.toContain('To commit:');
            expect(runStep({}).stdout).toContain('To commit: evals/rag/records/0123456789abcdef-01234567.json');
        });

        it('a set without distractor documents, the projects’, pays for no pass and misses none', () => {
            const out = runStep({ set: 'projects' });
            expect(out).toMatchObject({ status: 0, failedPass: false, record: { pass: false }, toCommit: { pass: false } });
            expect(out.calls).toEqual(['answers', 'judge', 'metered']);
            expect(out.stdout).toContain('This set has no distractor documents');
            expect(runStep({ set: 'projects', underFloor: true }).toCommit).toBeNull();
        });

        it.each<[string, Told]>([
            ['the answers', { answer: 1 }],
            ['the share, spent on the answers', { answer: 5 }],
            ['the judge', { judge: 4 }],
        ])('%s failing fails the step, and no pass is paid for', (_name, told) => {
            const out = runStep(told);
            expect(out.status).toBe(1);
            expect(out.calls).not.toContain('pass-answers');
            expect(out.toCommit).toBeNull();
        });
    });
});

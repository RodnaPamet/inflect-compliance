/**
 * The Ragas nightly's invariants (docs/ai-architecture/ragas.md, Phase 1).
 *
 *   1. A non-blocking judge stage carries a DATED `RAG-EVAL-NON-BLOCKING-UNTIL`
 *      marker, compared here with the real clock (the DAST lesson: a marker
 *      nobody parses never turns red). `continue-on-error` stands only on the
 *      judge step, and only while the marker stands.
 *   2. Off unless switched on: a scheduled run does nothing unless the
 *      product's switch for "ragas" answers true (owner decision 2026-11-27); every later step reads
 *      the first step's decision. Schedule and dispatch only, one at a time.
 *   3. The model key reaches ONE process, the metering proxy: it is read in the
 *      first step (presence only) and the judge step (which hands it to the
 *      proxy and unsets it), never job env, and the judge container is given
 *      no environment at all. The answer stage runs after the unset, holding
 *      only the marker its script requires, with NO model set (the assistant
 *      resolves its own production model, owner decision 2026-11-17), its
 *      turns sent to the proxy; the judge reads its file. The dedicated RAGAS_ANTHROPIC_API_KEY is
 *      preferred over the shared key (owner decision 2026-11-16), the
 *      workspace header goes only with the shared one, and the log names
 *      which secret was used, never its value — as garak's and Inspect's do.
 *   4. The embedder is the deployment's: the TEI image digest, model and Hub
 *      revision equal the canonical Compose file's, and the embedding variables
 *      are the ones docs/deployment.md gives the VM (the E5 prefixes, 384).
 *      So is the reranker (Retriever 2.4), which every scheduled run starts
 *      because production runs the reranked revision since 2026-12-17; a
 *      dispatch starts it unless `rerank` is unticked.
 *      And so is the parser (owner, 2026-12-12): Docling from the Compose
 *      file's definition and the parser route production sets, because the
 *      parser is a term of the revision the gate compares.
 *   5. The judge image: the base by digest, ragas and anthropic by exact
 *      version in the Dockerfile, pyproject and the full lock alike, every
 *      requirement of both locks (runtime and test stage) by sha256 hash,
 *      each installed with --no-deps --require-hashes and checked, analytics
 *      off; never the app image.
 *   6. The plan fits the share: the planned night (every set case judged at
 *      the judge's model and answered by the product at the assistant's model,
 *      plus the sentinels and the distractor pass), at the cost meter's prices,
 *      inside the ragas share (evals/cost-meter/shares.json), each model one the share
 *      lists and the answer model the assistant's own default; the judge's and the assistant's
 *      per-call output bounds inside the cap the workflow starts the proxy with.
 *   7. The distractor pass (Ragas 3.1) comes after the record, through the
 *      same proxy, over a copy: it replaces the record only when the record's
 *      own schema accepts it (tests/unit/rag-distractor-pass.test.ts runs the
 *      step), and a pass that measured nothing fails the run after the record
 *      was uploaded and held to its floors.
 *   8. The PM module's texts (Islestone 6.5d) are measured by dispatch only,
 *      and paid models are asked about them only by the choice that says so:
 *      every other choice about them skips the only step that holds the key.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { parseRagDistractors } from '@/lib/ai/evals/rag-distractors';
import { checkRagEvaluationSet } from '@/lib/ai/evals/rag-record';

import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** A TypeScript module with its comments blanked, so prose cannot satisfy an assertion about code. */
const readCode = (rel: string) => codeOf(read(rel));
const WORKFLOW_SRC = read('.github/workflows/rag-eval.yml');
/** The steps of a run that judges: the weekly one, and one about the projects' texts only where the choice asked for it. */
const JUDGED = "steps.key.outputs.present == 'true' && (env.RAG_EVAL_SET == 'seed-corpus' || inputs.measure == 'projects-judged')";
type Step = { id?: string; name?: string; if?: string; env?: Record<string, string>; run?: string; uses?: string; 'continue-on-error'?: boolean };
const WORKFLOW = yaml.load(WORKFLOW_SRC) as {
    on: Record<string, unknown>;
    concurrency?: unknown;
    permissions: Record<string, string>;
    jobs: {
        'rag-eval': { env: Record<string, string>; services: Record<string, { image: string }>; outputs: Record<string, string>; steps: Step[] };
        issue: { if: string; steps: Step[] };
    };
};
const JOB = WORKFLOW.jobs['rag-eval'];
const step = (id: string) => JOB.steps.find((s) => s.id === id || s.name === id);
const MARKER = /RAG-EVAL-NON-BLOCKING-UNTIL:\s*(\d{4}-\d{2}-\d{2})/g;

export function nonBlockingUntil(src: string): string | null {
    const dates = [...src.matchAll(MARKER)].map((m) => m[1]);
    if (dates.length > 1) throw new Error('more than one RAG-EVAL-NON-BLOCKING-UNTIL marker');
    return dates[0] ?? null;
}

export function deferralLapsed(until: string, today: Date): boolean {
    return today.toISOString().slice(0, 10) > until;
}

describe('the dated deferral', () => {
    it('compares the date with a clock (pinned against fixed days)', () => {
        expect(deferralLapsed('2027-02-28', new Date('2027-02-28T23:00:00Z'))).toBe(false);
        expect(deferralLapsed('2027-02-28', new Date('2027-03-01T00:00:00Z'))).toBe(true);
    });

    it('has not lapsed, and continue-on-error stands only on the judge step beside it', () => {
        const until = nonBlockingUntil(WORKFLOW_SRC);
        const nonBlocking = JOB.steps.filter((s) => s['continue-on-error'] === true).map((s) => s.id);
        if (until === null) {
            expect(nonBlocking).toEqual([]);
            return;
        }
        expect(deferralLapsed(until, new Date())).toBe(false);
        expect(nonBlocking).toEqual(['judge']);
    });
});

describe('the night is blocking (Ragas 2.3)', () => {
    it('carries no deferral: no step continues on error', () => {
        expect(nonBlockingUntil(WORKFLOW_SRC)).toBeNull();
        expect(JOB.steps.filter((s) => s['continue-on-error'] === true)).toEqual([]);
    });

    it('holds both verdicts to their floors, after the outputs are uploaded and without always()', () => {
        const names = JOB.steps.map((s) => s.name);
        const hold = step('Hold the floors (D-L4-9, D-EV-12)');
        expect(hold?.run).toContain(
            'npx tsx scripts/rag-eval/check.ts --hold-retrieval rag-out/retrieval-verdict.json --hold-record rag-out/record-verdict.json',
        );
        expect(hold?.run).toContain('set -euo pipefail');
        expect(hold?.if).toBe(JUDGED);
        expect(names.indexOf('Hold the floors (D-L4-9, D-EV-12)')).toBeGreaterThan(names.indexOf("Upload the night's outputs"));
    });
});

describe('off unless switched on', () => {
    it('decides in the first step and conditions every later step on it', () => {
        const first = JOB.steps[0];
        expect(first.id).toBe('key');
        // Owner decision 2026-11-27: the switch is the product's, read from
        // production over the CI token (tests/unit/evaluation-nightlies.test.ts
        // runs the gate); no repository variable switches it any more.
        expect(first.env?.ENABLED).toBeUndefined();
        expect(first.env?.NIGHTLY).toBe('ragas');
        expect(first.env?.SWITCH_URL).toBe('${{ vars.EVALS_SWITCH_URL }}');
        expect(first.env?.SWITCH_TOKEN).toBe('${{ secrets.EVALS_SWITCH_READ_TOKEN }}');
        expect(first.env?.EVENT).toBe('${{ github.event_name }}');
        expect(first.run).toContain('if [ "$EVENT" = "schedule" ] && [ "$ENABLED" != "true" ]; then');
        for (const s of JOB.steps.slice(1)) expect([s.name, s.if ?? '']).toEqual([s.name, expect.stringContaining("steps.key.outputs.present == 'true'")]);
    });

    it('is reachable only by schedule and dispatch', () => {
        expect(Object.keys(WORKFLOW.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    });

    it('never overlaps another run, so one share has one meter', () => {
        expect(WORKFLOW.concurrency).toEqual({ group: 'rag-eval', 'cancel-in-progress': false });
    });
});

describe('the model key reaches the metering proxy and nothing else', () => {
    it('is never job env, and only two steps read either key', () => {
        expect(JSON.stringify(JOB.env)).not.toContain('secrets.');
        for (const secret of ['secrets.RAGAS_ANTHROPIC_API_KEY', 'secrets.ANTHROPIC_API_KEY']) {
            const holders = JOB.steps.filter((s) => JSON.stringify(s.env ?? {}).includes(secret)).map((s) => s.id);
            expect(holders).toEqual(['key', 'judge']);
        }
        expect(step('key')?.env?.KEY).toBe('${{ secrets.RAGAS_ANTHROPIC_API_KEY || secrets.ANTHROPIC_API_KEY }}');
        expect(step('judge')?.env?.ANTHROPIC_API_KEY).toBe('${{ secrets.RAGAS_ANTHROPIC_API_KEY || secrets.ANTHROPIC_API_KEY }}');
    });

    it('prefers the dedicated key as garak and Inspect do: the header only with the shared key, the source logged by name', () => {
        const judge = step('judge');
        expect(judge?.env?.ANTHROPIC_WORKSPACE_ID).toBe("${{ secrets.RAGAS_ANTHROPIC_API_KEY == '' && vars.ANTHROPIC_WORKSPACE_ID || '' }}");
        expect(judge?.env?.KEY_SOURCE).toBe("${{ secrets.RAGAS_ANTHROPIC_API_KEY != '' && 'RAGAS_ANTHROPIC_API_KEY' || 'ANTHROPIC_API_KEY' }}");
        expect(judge?.run).toContain('rag-eval: judge key from ${KEY_SOURCE}; anthropic-workspace-id header: $([ -n "${ANTHROPIC_WORKSPACE_ID}" ] && echo sent || echo \'not sent\')');
        expect(judge?.run).not.toMatch(/echo[^\n]*\$\{?ANTHROPIC_WORKSPACE_ID\}?"?\s*$/m);
    });

    it('starts the proxy for the ragas share, unsets the key, and runs the judge container with no environment', () => {
        const run = step('judge')?.run ?? '';
        expect(run).toMatch(/^\s*COST_METER_JOB=ragas COST_METER_PORT=8787 COST_METER_MAX_OUTPUT_TOKENS=8192 node evals\/cost-meter\/anthropic-proxy\.mjs & proxy=\$!$/m);
        expect(run.indexOf('unset ANTHROPIC_API_KEY')).toBeGreaterThan(run.indexOf('anthropic-proxy.mjs'));
        expect(run.indexOf('unset ANTHROPIC_API_KEY')).toBeLessThan(run.indexOf('docker run'));
        const docker = run.slice(run.indexOf('docker run')).split('\n').slice(0, 5).join('\n');
        expect(docker).not.toMatch(/\s(-e|--env|--env-file)\s/);
        expect(docker).toContain('--proxy http://127.0.0.1:8787');
        expect(run).not.toMatch(/echo[^\n]*\$\{?ANTHROPIC_API_KEY/);
    });

    it('starts nothing without a key', () => {
        const run = step('judge')?.run ?? '';
        expect(run.indexOf('if [ "$JUDGE" != "true" ]; then')).toBeGreaterThanOrEqual(0);
        expect(run.indexOf('if [ "$JUDGE" != "true" ]; then')).toBeLessThan(run.indexOf('anthropic-proxy.mjs'));
        expect(JOB.env).not.toHaveProperty('RAG_EVAL_ANSWER_URL');
    });

    it('asks the product in process after the key is unset, with the marker for a key and no model of its own, and the judge reads its file', () => {
        const run = step('judge')?.run ?? '';
        const answer = run.indexOf('npx tsx scripts/rag-eval/answer.ts');
        expect(answer).toBeGreaterThan(run.indexOf('unset ANTHROPIC_API_KEY'));
        expect(answer).toBeLessThan(run.indexOf('docker run'));
        const command = run.slice(run.lastIndexOf('\n', run.indexOf('ANTHROPIC_API_KEY=held-by-the-metering-proxy')), answer);
        expect(command).toContain('ANTHROPIC_API_KEY=held-by-the-metering-proxy AI_RISK_DAILY_QUOTA=100 AI_RISK_USER_RPM=100');
        // The answers are the assistant's own model's: nothing in the job or the
        // step names one, so it resolves as the deployment's does.
        expect(command).not.toContain('AGENT_FLUE_MODEL=');
        expect(JSON.stringify(JOB.env)).not.toContain('AGENT_FLUE_MODEL');
        expect(JSON.stringify(step('judge')?.env ?? {})).not.toContain('AGENT_FLUE_MODEL');
        expect(readCode('scripts/rag-eval/answer.ts')).toContain("export const PROXY_HELD_KEY = 'held-by-the-metering-proxy';");
        expect(run).toContain('--proxy http://127.0.0.1:8787 --out rag-out/answers.json');
        expect(run).toContain('--answers /out/answers.json');
        // The judge runs only on a complete set of answers; a share spent while answering is said so.
        expect(run).toMatch(/if \[ "\$answer_status" = "0" \]; then\n\s+chmod 777 rag-out\n\s+docker run/);
        expect(run).toContain('if [ "$answer_status" = "5" ]; then');
        // There is no answer route to call: nothing in the step names a URL for one.
        expect(run).not.toMatch(/answer-url|RAG_EVAL_ANSWER_URL/);
    });
});

describe('the distractor pass costs the run its green, never the record (Ragas 3.1)', () => {
    const run = step('judge')?.run ?? '';
    const at = (needle: string) => {
        const i = run.indexOf(needle);
        if (i < 0) throw new Error(`the judge step has no "${needle}"`);
        return i;
    };

    it('builds the distractor tenant from the committed documents', () => {
        expect(step('Build the corpus (answer, probe and filler tenants)')?.run).toContain('--distractors evals/rag/distractors/seed-corpus.json');
    });

    it('asks and scores after the record is written and before the proxy goes, through the proxy, never holding the key', () => {
        const ask = at('scripts/rag-eval/answer.ts --pass distractors');
        const score = at('-m inflect_rag.noise');
        expect(ask).toBeGreaterThan(at('--out /out/record.json'));
        expect(score).toBeGreaterThan(ask);
        expect(score).toBeLessThan(at('kill "$proxy"'));
        const command = run.slice(run.lastIndexOf('ANTHROPIC_API_KEY=', ask), ask);
        expect(command).toMatch(/^ANTHROPIC_API_KEY=held-by-the-metering-proxy /);
        const container = run.slice(run.lastIndexOf('docker run', score), at('--out /out/record-with-pass.json'));
        expect(container).not.toMatch(/\s(-e|--env|--env-file)\s/);
        expect(container).toContain('--proxy http://127.0.0.1:8787');
        expect(container).toContain('--record /out/record.json');
    });

    it('fails the run on a failed pass, after the record was uploaded and held to its floors', () => {
        const names = JOB.steps.map((s) => s.name);
        const require_ = step('Require the distractor pass (Ragas 3.1)');
        expect(require_?.if).toBe("steps.key.outputs.present == 'true' && steps.judge.outputs.distractor_pass == 'failed'");
        expect(require_?.run).toMatch(/^exit 1$/m);
        expect(names.indexOf(require_?.name)).toBeGreaterThan(names.indexOf('Hold the floors (D-L4-9, D-EV-12)'));
        // The issue job says so too, from the output the judge step gave.
        expect(JOB.outputs.distractor_pass).toBe('${{ steps.judge.outputs.distractor_pass }}');
        const issue = WORKFLOW.jobs.issue.steps.find((s) => s.name === 'Open or update the RAG eval issue');
        expect(issue?.env?.DISTRACTOR_PASS).toBe('${{ needs.rag-eval.outputs.distractor_pass }}');
        expect(issue?.run).toContain('[ "$DISTRACTOR_PASS" != "failed" ]');
    });
});

describe('the PM module’s texts are measured by dispatch, and paid for only by the choice that says so (Islestone 6.5d, question 5)', () => {
    const dispatch = WORKFLOW.on.workflow_dispatch as { inputs: Record<string, { type?: string; default?: unknown; options?: string[] }> };
    const CHOICES = ['knowledge', 'projects', 'projects-judged'];

    /**
     * A step's or a job's condition, or an expression of the job env, worked out
     * for one choice (`undefined`: the schedule, which passes no input). Only the
     * operators these use are read, and anything left over is refused.
     */
    const evaluate = (expression: string, measure: string | undefined, env: Record<string, unknown> = {}): unknown => {
        const js = expression
            .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
            .replace(/startsWith\(inputs\.measure, '([^']*)'\)/g, (_m, prefix: string) => String((measure ?? '').startsWith(prefix)))
            .replace(/always\(\)|(steps\.key|needs\.rag-eval)\.outputs\.present == 'true'/g, 'true')
            .replace(/inputs\.measure/g, JSON.stringify(measure ?? ''))
            .replace(/inputs\.rerank/g, 'true')
            .replace(/env\.RAG_EVAL_SET/g, JSON.stringify(env.RAG_EVAL_SET ?? ''))
            .replace(/github\.event_name/g, JSON.stringify(measure === undefined ? 'schedule' : 'workflow_dispatch'))
            .replace(/steps\.judge\.outputs\.distractor_pass/g, "''");
        if (!/^(?:"[^"]*"|'[^']*'|true|false|[\s()!]|==|!=|&&|\|\|)+$/.test(js)) throw new Error(`not an expression this reads: ${js}`);
        return new Function(`return (${js});`)();
    };
    const envFor = (measure: string | undefined) => Object.fromEntries(Object.entries(JOB.env).map(([k, v]) => [k, v.startsWith('${{') ? evaluate(v, measure) : v]));
    const stepsFor = (measure: string | undefined) => JOB.steps.slice(1).filter((s) => evaluate(s.if ?? 'true', measure, envFor(measure)));
    const namesFor = (measure: string | undefined) => stepsFor(measure).map((s) => s.name ?? '');
    /** What spends: a step that is given a model key, and one that asks or judges. */
    const spends = (s: Step) => /secrets\.\w*ANTHROPIC/.test(JSON.stringify(s.env ?? {})) || /answer\.ts|anthropic-proxy|inflect-ragas/.test(s.run ?? '');

    it('is one choice, which is the weekly measurement unless a person picks another', () => {
        expect(dispatch.inputs.measure).toMatchObject({ type: 'choice', default: 'knowledge', options: CHOICES });
    });

    it('the reader of conditions refuses what it does not know', () => {
        expect(() => evaluate("contains(inputs.measure, 'x')", 'projects')).toThrow(/not an expression/);
        expect(evaluate(JUDGED, 'projects', { RAG_EVAL_SET: 'projects' })).toBe(false);
    });

    it('the schedule and `knowledge` run the same steps over the weekly set, and none of the projects’', () => {
        // The weekly run counts a person's calls as production does.
        expect(envFor(undefined)).toMatchObject({ RAG_EVAL_SET: 'seed-corpus', PM_KNOWLEDGE: '0', RATE_LIMIT_ENABLED: '1' });
        expect(envFor('knowledge')).toEqual(envFor(undefined));
        expect(namesFor('knowledge')).toEqual(namesFor(undefined));
        expect(namesFor(undefined).filter((n) => /projects|retrieval floors alone/.test(n))).toEqual([]);
        expect(stepsFor(undefined).filter(spends).map((s) => s.id ?? s.name)).toEqual(['Build the Ragas image (its tests are the gate)', 'judge']);
    });

    it('`projects` measures the retrieval and the similarities and runs no step that can spend', () => {
        expect(envFor('projects')).toMatchObject({ RAG_EVAL_SET: 'projects', PM_KNOWLEDGE: '1', RATE_LIMIT_ENABLED: '0' });
        expect(stepsFor('projects').filter(spends)).toEqual([]);
        expect(namesFor('projects')).toEqual(
            expect.arrayContaining(['Build the corpus of projects and read their similarities', 'Retrieval figures (recall@10 vs exact, p95 latency)', 'Hold the retrieval floors alone (D-L4-9)', "Upload the night's outputs"]),
        );
        expect(namesFor('projects')).not.toContain('Hold the floors (D-L4-9, D-EV-12)');
        expect(step('Hold the retrieval floors alone (D-L4-9)')?.run).toContain('--hold-record not-asked');
        // A choice that no one has thought of yet spends nothing either.
        expect(stepsFor('projects-of-a-later-day').filter(spends)).toEqual([]);
    });

    it('`projects-judged` asks and judges too, and is held to every floor', () => {
        expect(envFor('projects-judged')).toMatchObject({ RAG_EVAL_SET: 'projects', PM_KNOWLEDGE: '1' });
        expect(namesFor('projects-judged')).toEqual(expect.arrayContaining(['Answer and judge (Ragas record)', 'Hold the floors (D-L4-9, D-EV-12)']));
        expect(namesFor('projects-judged')).not.toContain('Hold the retrieval floors alone (D-L4-9)');
        // Neither starts what no module's search uses, and neither files the weekly run's issue.
        for (const m of ['projects', 'projects-judged']) {
            expect(namesFor(m).filter((n) => /Docling|reranker|answer, probe and filler tenants|Name what this run measures/.test(n))).toEqual([]);
            expect(evaluate(WORKFLOW.jobs.issue.if, m)).toBe(false);
        }
        expect(evaluate(WORKFLOW.jobs.issue.if, undefined)).toBe(true);
    });
});

describe('the embedder is the deployment’s', () => {
    const compose = yaml.load(read('deploy/docker-compose.prod.yml')) as { services: Record<string, { image: string; command: string[] }> };
    const tei = compose.services['tei-embed'];
    const arg = (name: string) => tei.command[tei.command.indexOf(name) + 1];
    const start = step('Start TEI (the deployment’s embedder)') ?? step('Start TEI (the deployment\'s embedder)');

    it('runs the canonical image, model and Hub revision', () => {
        const run = start?.run ?? '';
        expect(run).toContain(tei.image);
        expect(run).toContain(`--model-id ${arg('--model-id')} --revision ${arg('--revision')}`);
        expect(JOB.env.AI_EMBED_LOCAL_MODEL).toBe(arg('--model-id'));
        expect(run).toContain('-p 127.0.0.1:8080:8080');
    });

    it('configures the embedding route as the VM does (docs/deployment.md: the E5 prefixes)', () => {
        expect(JOB.env.AI_EMBED_LOCAL_QUERY_PREFIX).toBe('query: ');
        expect(JOB.env.AI_EMBED_LOCAL_PASSAGE_PREFIX).toBe('passage: ');
        expect(JOB.env.AI_EMBED_LOCAL_DIMENSIONS).toBe('384');
        expect(JOB.env.VECTOR_STORE_BACKEND).toBe('pgvector');
        expect(JOB.env.AI_EMBED_LOCAL_BASE_URL).toBe('http://127.0.0.1:8080');
    });

    it('states the corpus as positive integers', () => {
        for (const k of ['RAG_EVAL_PROBE_TENANT_CHUNKS', 'RAG_EVAL_SCALE_MULTIPLE']) expect(JOB.env[k]).toMatch(/^[1-9]\d*$/);
    });

    it('runs on the pgvector Postgres image the other evaluation nightlies use', () => {
        const garak = yaml.load(read('.github/workflows/garak.yml')) as { jobs: { garak: { services: { postgres: { image: string } } } } };
        expect(JOB.services.postgres.image).toBe(garak.jobs.garak.services.postgres.image);
    });
});

describe('the parser is the deployment’s, so the record is for production’s revision', () => {
    const start = step('Start Docling (the deployment’s parser)') ?? step('Start Docling (the deployment\'s parser)');
    const compose = yaml.load(read('deploy/docker-compose.prod.yml')) as { services: Record<string, unknown> };

    it('starts Docling from the Compose file’s own definition, on loopback', () => {
        expect(compose.services.docling).toBeDefined();
        expect(start?.run).toContain('npx tsx scripts/parse-fidelity/service.ts start --name docling --publish 127.0.0.1:5001:5001');
        expect(start?.if).toBe("steps.key.outputs.present == 'true' && env.RAG_EVAL_SET == 'seed-corpus'");
    });

    it('configures the parser route production sets, and the corpus’s storage and scan verdict for this job only', () => {
        expect(JOB.env.DOC_PARSER_BASE_URL).toBe('http://127.0.0.1:5001');
        expect(JOB.env.STORAGE_PROVIDER).toBe('local');
        expect(JOB.env.FILE_STORAGE_ROOT).toMatch(/^\/tmp\//);
        expect(JOB.env.AV_WEBHOOK_SECRET).toMatch(/^ci-rag-eval-/);
        // A CI-only value: never one of the repository's secrets.
        expect(JOB.env.AV_WEBHOOK_SECRET).not.toContain('secrets.');
    });

    it('starts before the corpus is built, after the embedder', () => {
        const at = (name: string) => JOB.steps.findIndex((s) => s.name === name);
        const me = JOB.steps.indexOf(start as Step);
        expect(me).toBeGreaterThan(-1);
        expect(me).toBeLessThan(at('Build the corpus (answer, probe and filler tenants)'));
        expect(me).toBeGreaterThan(JOB.steps.findIndex((s) => (s.name ?? '').startsWith('Start TEI (the deployment') && (s.name ?? '').includes('embedder')));
    });
});

describe('the reranker is the deployment’s, and every scheduled run starts it', () => {
    const compose = yaml.load(read('deploy/docker-compose.prod.yml')) as { services: Record<string, { image: string; command: string[] }> };
    const tei = compose.services['tei-rerank'];
    const arg = (name: string) => tei.command[tei.command.indexOf(name) + 1];
    const start = step('Start TEI (the deployment’s reranker)') ?? step('Start TEI (the deployment\'s reranker)');
    const dispatch = WORKFLOW.on.workflow_dispatch as { inputs?: Record<string, { type?: string; default?: unknown }> } | null;

    it('exists, against a Compose service that exists (the scan is not vacuous)', () => {
        expect(tei).toBeDefined();
        expect(start?.run).toBeDefined();
    });

    it('runs the canonical image, model, Hub revision and batch size, on loopback', () => {
        const run = start?.run ?? '';
        expect(run).toContain(tei.image);
        expect(run).toContain(`--model-id ${arg('--model-id')} --revision ${arg('--revision')}`);
        expect(run).toContain(`--max-client-batch-size ${arg('--max-client-batch-size')}`);
        expect(run).toContain('-p 127.0.0.1:8081:8080');
    });

    it('hands the later steps the route the VM is given, only once it answers', () => {
        const lines = (start?.run ?? '').split('\n').map((l) => l.trim()).filter((l) => l.includes('GITHUB_ENV'));
        expect(lines).toEqual([
            'echo "AI_RERANK_LOCAL_BASE_URL=http://127.0.0.1:8081" >> "$GITHUB_ENV"',
            `echo "AI_RERANK_LOCAL_MODEL=${arg('--model-id')}" >> "$GITHUB_ENV"`,
        ]);
        expect(start?.run ?? '').toMatch(/if curl -fsS http:\/\/127\.0\.0\.1:8081\/health[^\n]*; then\n\s+echo "The reranker is up/);
    });

    it('a scheduled run always reranks, and a dispatch does unless the boolean input is unticked', () => {
        // Production runs the reranked revision (AI_RERANK_LOCAL_* set on the
        // VM 2026-12-17), so the weekly record must be measured under it.
        expect(dispatch?.inputs?.rerank).toMatchObject({ type: 'boolean', default: true });
        expect(start?.if).toBe("steps.key.outputs.present == 'true' && env.RAG_EVAL_SET == 'seed-corpus' && (github.event_name == 'schedule' || inputs.rerank)");
        expect(Object.keys(JOB.env).filter((k) => k.startsWith('AI_RERANK_'))).toEqual([]);
    });

    it('starts before the corpus is built and the retrieval figures are read', () => {
        const at = (name: string) => JOB.steps.findIndex((s) => s.name === name);
        const me = JOB.steps.indexOf(start as Step);
        expect(me).toBeGreaterThan(JOB.steps.findIndex((s) => (s.name ?? '').startsWith('Start TEI (the deployment') && s !== start));
        expect(me).toBeLessThan(at('Build the corpus (answer, probe and filler tenants)'));
        expect(me).toBeLessThan(at('Retrieval figures (recall@10 vs exact, p95 latency)'));
    });
});

/**
 * A hash-pinned lock (`pip-compile --generate-hashes`'s format): every
 * requirement is `name==version` followed by at least one `--hash=sha256:`,
 * continued with a backslash. Anything else is refused, so an unhashed or
 * unpinned line cannot slip in beside the hashed ones.
 */
export function parseHashedLock(src: string, file: string): Map<string, { version: string; hashes: string[] }> {
    const out = new Map<string, { version: string; hashes: string[] }>();
    const requirements = src
        .split('\n')
        .filter((l) => !l.startsWith('#'))
        .join('\n')
        .replace(/ \\\n\s+/g, ' ')
        .split('\n')
        .filter((l) => l.trim() !== '');
    for (const r of requirements) {
        const m = /^([A-Za-z0-9_.-]+)==([^\s]+)((?: --hash=sha256:[0-9a-f]{64})+)$/.exec(r);
        if (!m) throw new Error(`${file}: not name==version with sha256 hashes: ${r.slice(0, 120)}`);
        const name = m[1].toLowerCase();
        if (out.has(name)) throw new Error(`${file}: ${name} is pinned twice`);
        out.set(name, { version: m[2], hashes: m[3].trim().split(' ').map((h) => h.slice('--hash=sha256:'.length)) });
    }
    return out;
}

describe('the judge image', () => {
    const docker = read('evals/rag/Dockerfile');
    const hashed = parseHashedLock(read('evals/rag/requirements.lock'), 'requirements.lock');
    const lock = new Map([...hashed].map(([name, r]) => [name, r.version] as const));
    const testLock = parseHashedLock(read('evals/rag/requirements-test.lock'), 'requirements-test.lock');
    const pyproject = read('evals/rag/pyproject.toml');

    it('the hashed-lock reader refuses an unhashed, unpinned or repeated line', () => {
        const h = `--hash=sha256:${'a'.repeat(64)}`;
        expect(parseHashedLock(`# c\nx==1 \\\n    ${h} \\\n    ${h}\n`, 't').get('x')).toEqual({ version: '1', hashes: ['a'.repeat(64), 'a'.repeat(64)] });
        expect(() => parseHashedLock('x==1\n', 't')).toThrow(/sha256 hashes/);
        expect(() => parseHashedLock(`x>=1 \\\n    ${h}\n`, 't')).toThrow(/sha256 hashes/);
        expect(() => parseHashedLock(`x==1 \\\n    ${h}\nX==2 \\\n    ${h}\n`, 't')).toThrow(/pinned twice/);
    });

    it('pins every requirement of both locks by hash, and installs each by hash alone', () => {
        expect(hashed.size).toBeGreaterThan(50);
        expect([...testLock.keys()].sort()).toEqual(['iniconfig', 'pluggy', 'pytest']);
        // The test stage's pins do not shadow the runtime set's.
        for (const name of testLock.keys()) expect(hashed.has(name)).toBe(false);
        expect(docker).toMatch(/^\s+&& pip install --no-deps --require-hashes -r requirements\.lock \\\n\s+&& pip check$/m);
        expect(docker).toMatch(/^RUN pip install --no-deps --require-hashes -r requirements-test\.lock \\\n\s+&& pip check$/m);
        // Every pip install in the image is one of those two.
        expect([...docker.matchAll(/pip install[^\n]*/g)].map((m) => m[0])).toEqual([
            'pip install --no-deps --require-hashes -r requirements.lock \\',
            'pip install --no-deps --require-hashes -r requirements-test.lock \\',
        ]);
        const testExtra = /^test = (\[.*\])$/m.exec(pyproject)?.[1];
        expect(JSON.parse(testExtra ?? '[]')).toEqual([`pytest==${testLock.get('pytest')?.version}`]);
    });

    it('pins the base by digest and every dependency by exact version', () => {
        expect(docker).toMatch(/^FROM python:3\.12-slim@sha256:[0-9a-f]{64} AS runtime$/m);
        const ragas = /^ARG RAGAS_VERSION=(\d+\.\d+\.\d+)$/m.exec(docker)?.[1];
        expect(ragas).toBeDefined();
        expect(lock.get('ragas')).toBe(ragas);
        const deps = /^dependencies = (\[.*\])$/m.exec(pyproject)?.[1];
        expect(JSON.parse(deps ?? '[]')).toEqual([`ragas==${ragas}`, `anthropic==${lock.get('anthropic')}`]);
        expect(docker).toMatch(/^RUN grep -q "\^ragas==\$\{RAGAS_VERSION\} " requirements\.lock \\$/m);
        expect(docker).toMatch(/RAGAS_DO_NOT_TRACK=true/);
    });

    it('builds its test stage before the image the workflow runs', () => {
        const run = step('Build the Ragas image (its tests are the gate)')?.run ?? '';
        expect(run.indexOf('docker build --target test evals/rag')).toBeGreaterThanOrEqual(0);
        expect(run.indexOf('docker build --target test evals/rag')).toBeLessThan(run.indexOf('docker build -t inflect-ragas:ci evals/rag'));
    });

    it('never enters the app image', () => {
        expect(read('Dockerfile')).not.toMatch(/ragas/i);
    });
});

describe('the plan fits the ragas share of the shared cap (D-EV-2, D-EV-11)', () => {
    const shares = JSON.parse(read('evals/cost-meter/shares.json'));
    const prices = JSON.parse(read('evals/cost-meter/prices.json'));
    const budget = JSON.parse(read('evals/rag/budget.json'));
    const set = JSON.parse(read('evals/rag/sets/seed-corpus.json'));

    const cost = (p: { model: string; inputTokens: number; outputTokens: number }) => {
        expect(shares.shares.ragas.models).toContain(p.model);
        const price = prices.models[p.model];
        return (p.inputTokens * price.usdPerMillionInputTokens + p.outputTokens * price.usdPerMillionOutputTokens) / 1e6;
    };
    const judgeCase = () => cost({ ...budget.plannedCase, model: budget.judge.model });

    it('the planned night — every case judged and answered by the product, the sentinels judged, and the distractor pass — costs no more than the share', () => {
        const pass = budget.distractorCases * (cost({ ...budget.plannedDistractorCase, model: budget.judge.model }) + cost(budget.plannedAnswer));
        const night = set.cases.length * (judgeCase() + cost(budget.plannedAnswer)) + budget.sentinelCases * judgeCase() + pass;
        expect(night).toBeLessThanOrEqual(shares.shares.ragas.usd);
        // The pass is planned for every case it asks, and stays a small part of the night.
        const checked = checkRagEvaluationSet(set);
        if (!checked.ok) throw new Error(checked.detail);
        expect(budget.distractorCases).toBe(parseRagDistractors(JSON.parse(read('evals/rag/distractors/seed-corpus.json')), checked.set).caseIds.length);
        expect(pass).toBeGreaterThan(0);
        expect(pass).toBeLessThan(1);
        // The answers are in the plan, and measured, not left out.
        expect(budget.plannedAnswer.inputTokens).toBeGreaterThan(0);
        expect(budget.plannedAnswer.basis).toMatch(/^Measured \d{4}-\d{2}-\d{2}/);
    });

    it('a judged run of the projects’ set fits the same share', () => {
        const projects = JSON.parse(read('evals/rag/sets/projects.json'));
        const run = projects.cases.length * (judgeCase() + cost(budget.plannedAnswer)) + budget.sentinelCases * judgeCase();
        expect(run).toBeGreaterThan(0);
        expect(run).toBeLessThanOrEqual(shares.shares.ragas.usd);
    });

    it('the judge is Haiku and the answers are priced at the assistant’s own model (owner decision 2026-11-17)', () => {
        const judge = readCode('evals/rag/inflect_rag/judge.py');
        expect(/^JUDGE_MODEL = "([^"]+)"$/m.exec(judge)?.[1]).toBe(budget.judge.model);
        expect(budget.judge.model).toBe('claude-haiku-4-5');
        const assistant = /export const AGENT_FLUE_MODEL_DEFAULT = '([^']+)';/.exec(readCode('src/lib/ai/model-defaults.ts'))?.[1];
        expect(budget.plannedAnswer.model).toBe(assistant);
        expect(readCode('src/env.ts')).toContain('AGENT_FLUE_MODEL: z.string().default(AGENT_FLUE_MODEL_DEFAULT),');
    });

    it('the judge and the assistant ask for output bounds inside the cap the workflow starts the proxy with', () => {
        const judge = read('evals/rag/inflect_rag/judge.py');
        expect(Number(/^JUDGE_MAX_TOKENS = (\d+)$/m.exec(judge)?.[1])).toBe(budget.judge.maxTokensPerCall);
        const cap = Number(/COST_METER_MAX_OUTPUT_TOKENS=(\d+) node evals\/cost-meter\/anthropic-proxy\.mjs/.exec(step('judge')?.run ?? '')?.[1]);
        expect(cap).toBeGreaterThan(0);
        expect(budget.judge.maxTokensPerCall).toBeLessThanOrEqual(cap);
        const assistant = Number(/^export const MAX_TOKENS = (\d+);$/m.exec(readCode('src/app-layer/ai/assistant/turn-provider.ts'))?.[1]);
        expect(assistant).toBeGreaterThan(0);
        expect(assistant).toBeLessThanOrEqual(cap);
        expect(Number(/strictness: int = (\d+)\):$/m.exec(judge)?.[1])).toBe(budget.judge.answerRelevancyStrictness);
    });
});

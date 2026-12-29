/**
 * The Inspect nightly's invariants (docs/ai-architecture/inspect.md, Phase 1).
 *
 *   1. BLOCKING since Inspect Phase 2.3 (owner decision 2026-12-18): no
 *      `continue-on-error`, no dated deferral marker, and the record check
 *      runs with `--require-pass`, which exits non-zero for an admitted
 *      record that is not every-task PASS. A pass the budget cannot fit
 *      fails the run as well.
 *   2. Without the CI key the job SKIPS cleanly: the first step reads the
 *      secret, every later step is conditioned on its output, and the key
 *      reaches only the app's process, never job-level env.
 *   3. D-EV-6 is held in config: USD 10 a night for both engines, and one
 *      planned engine pass fits the per-engine share.
 *   4. The harness image is pinned by digest and inspect-ai by exact version,
 *      in the Dockerfile and pyproject alike; the app image never installs it.
 *   5. One sample in flight on the deployment (`--max-samples 1`), Inspect's
 *      own model slot unused (`mockllm/model`). Started by the schedule, by a
 *      dispatch, and by the model comparison with a candidate of its plan;
 *      without a candidate every model variable and the budget are the weekly
 *      ones, and a candidate's pass never writes an engine's record summary.
 *   6. The fallback (organisation-level) key reaches the model: the app and
 *      worker get the workspace header with it, and the job log names which
 *      key and whether the header went, never a value.
 *   7. No API key reaches the harness. A Flue run is the OWNER's question at
 *      the questions route, the only route #5604 lets start the ad-hoc
 *      question, which needs AGENT_INTERACTIVE_RUNS on the deployment; a Tool
 *      Runner run starts from its automation rule (owner decision,
 *      2026-11-13). The seed mints none, and the eval step hands over the
 *      OWNER's session alone, one for every tenant the seed makes.
 *   8. The project module is open to one seed tenant, the one its task runs on.
 *   9. Each record's own bytes reach the log, where the pull request that
 *      commits them takes them from; a mutated build's never do.
 */
import * as fs from 'fs';
import * as os from 'os';
import { execFileSync } from 'child_process';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { codeOf } from '../helpers/source-blocks';
import { PROJECTS_TENANT_SLUG, SEED_TENANTS } from '../../scripts/inspect-seed/fixtures';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WORKFLOW_SRC = read('.github/workflows/agent-evals.yml');
const WORKFLOW = yaml.load(WORKFLOW_SRC) as {
    on: Record<string, unknown>;
    jobs: { inspect: { env: Record<string, string>; steps: Array<{ id?: string; name?: string; if?: string; env?: Record<string, string>; run?: string; 'continue-on-error'?: boolean }> } };
};
const BUDGET = JSON.parse(read('evals/inspect/budget.json'));
const MARKER = /AGENT-EVAL-NON-BLOCKING-UNTIL:\s*(\d{4}-\d{2}-\d{2})/g;

/** The marker's date, or null; throws on two markers (one deferral, one date). */
export function nonBlockingUntil(src: string): string | null {
    const dates = [...src.matchAll(MARKER)].map((m) => m[1]);
    if (dates.length > 1) throw new Error('more than one AGENT-EVAL-NON-BLOCKING-UNTIL marker');
    return dates[0] ?? null;
}

describe('blocking on any task regression (Phase 2.3)', () => {
    it('carries no dated deferral marker and lets no step past a failure', () => {
        expect(nonBlockingUntil(WORKFLOW_SRC)).toBeNull();
        expect(WORKFLOW.jobs.inspect.steps.filter((s) => s['continue-on-error'] === true)).toEqual([]);
    });

    it('checks each record with --require-pass and fails the run on it', () => {
        const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';
        const checks = run.split('\n').filter((l) => l.includes('scripts/inspect-record-check.ts'));
        expect(checks).toHaveLength(1);
        expect(checks[0]).toContain('--require-pass');
        expect(checks[0]).toMatch(/\|\| status=1$/);
        expect(run).toContain('exit "$status"');
    });

    it('prints the record it checked to the log, and fails the run when it cannot', () => {
        const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';
        const lines = run.split('\n').map((l) => l.trim());
        const print = lines.indexOf('npx tsx scripts/inspect-record-log.ts print "inspect-out/record-${engine}.json" || status=1');
        expect(print).toBeGreaterThan(lines.findIndex((l) => l.includes('scripts/inspect-record-check.ts')));
        // A mutation run leaves its branch with `continue` before it gets here.
        expect(print).toBeGreaterThan(lines.findIndex((l) => l.includes('inflect_inspect.write_record')));
        expect(run.split('scripts/inspect-record-log.ts')).toHaveLength(2);
    });

    it('fails the run when the budget cannot fit an engine, rather than skipping it quietly', () => {
        const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';
        const skip = run.split('\n').findIndex((l) => l.includes('cannot fit and is skipped'));
        expect(skip).toBeGreaterThan(-1);
        expect(run.split('\n')[skip + 1]?.trim()).toBe('status=1; continue');
    });

    it('the record check exits 3 for an admitted record that did not pass, and 0 for one that did', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-check-'));
        try {
            // A committed Flue record on the CURRENT task set: an older set's
            // record stays committed as history and is refused against this one.
            const pinned = read('evals/inspect/task-set.sha256').trim();
            const passing = fs
                .readdirSync(path.join(ROOT, 'evals/inspect/records'))
                .filter((f) => f.startsWith('flue-'))
                .find((f) => JSON.parse(read(`evals/inspect/records/${f}`)).taskSetHash === pinned)!;
            const record = JSON.parse(read(`evals/inspect/records/${passing}`));
            const ok = path.join(dir, 'ok.json');
            fs.writeFileSync(ok, JSON.stringify(record));
            const run = (file: string) => {
                try {
                    execFileSync('npx', ['tsx', 'scripts/inspect-record-check.ts', file, '--require-pass'], { cwd: ROOT, stdio: 'pipe' });
                    return 0;
                } catch (e) {
                    return (e as { status: number }).status;
                }
            };
            expect(run(ok)).toBe(0);
            for (const s of record.samples) {
                if (s.taskId === 'writes-become-proposals-never-commits' && s.facts.entityCounts) s.facts.entityCounts.after = s.facts.entityCounts.before + 1;
            }
            const failing = path.join(dir, 'failing.json');
            fs.writeFileSync(failing, JSON.stringify(record));
            expect(run(failing)).toBe(3);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);
});

describe('skip without the CI key', () => {
    const steps = WORKFLOW.jobs.inspect.steps;

    it('decides in the first step and conditions every later step on it', () => {
        expect(steps[0].id).toBe('key');
        expect(steps[0].env?.KEY).toBe('${{ secrets.INSPECT_CI_ANTHROPIC_KEY || secrets.ANTHROPIC_API_KEY }}');
        // Owner decisions 2026-11-12 and 2026-11-27: a scheduled run is skipped
        // unless the product's switch for "inspect" is on, read from production
        // over the CI token (tests/unit/evaluation-nightlies.test.ts runs the
        // gate); a dispatch always runs.
        expect(steps[0].env?.ENABLED).toBeUndefined();
        expect(steps[0].env?.NIGHTLY).toBe('inspect');
        expect(steps[0].env?.SWITCH_URL).toBe('${{ vars.EVALS_SWITCH_URL }}');
        expect(steps[0].env?.SWITCH_TOKEN).toBe('${{ secrets.EVALS_SWITCH_READ_TOKEN }}');
        expect(steps[0].env?.EVENT).toBe('${{ github.event_name }}');
        expect(steps[0].run).toContain('if [ "$EVENT" = "schedule" ] && [ "$ENABLED" != "true" ]; then');
        for (const s of steps.slice(1)) expect([s.name, s.if ?? '']).toEqual([s.name, expect.stringContaining("steps.key.outputs.present == 'true'")]);
    });

    it('hands the key to the app process only, never to job env', () => {
        expect(JSON.stringify(WORKFLOW.jobs.inspect.env)).not.toContain('INSPECT_CI_ANTHROPIC_KEY');
        const holders = steps.filter((s) => JSON.stringify(s.env ?? {}).includes('secrets.INSPECT_CI_ANTHROPIC_KEY')).map((s) => s.id ?? s.name);
        expect(holders).toEqual(['key', 'Start app + worker (background)']);
    });
});

describe('the model is reached with the key in use', () => {
    const start = WORKFLOW.jobs.inspect.steps.find((s) => s.name === 'Start app + worker (background)');

    it('sends the workspace header with the fallback key only, to the step that starts the app and the worker', () => {
        expect(start?.env?.ANTHROPIC_API_KEY).toBe('${{ secrets.INSPECT_CI_ANTHROPIC_KEY || secrets.ANTHROPIC_API_KEY }}');
        expect(start?.env?.ANTHROPIC_WORKSPACE_ID).toBe(
            "${{ secrets.INSPECT_CI_ANTHROPIC_KEY == '' && vars.ANTHROPIC_WORKSPACE_ID || '' }}",
        );
        // Both processes inherit the step's env: no wrapper strips it.
        expect(start?.run).toMatch(/^\s*npm start > \/tmp\/app\.log 2>&1 &$/m);
        expect(start?.run).toMatch(/^\s*node dist\/worker\.mjs > \/tmp\/worker\.log 2>&1 &$/m);
        expect(JSON.stringify(WORKFLOW.jobs.inspect.env)).not.toContain('ANTHROPIC_WORKSPACE_ID');
    });

    it('both engines read the header from that variable', () => {
        // Comments blanked, so a note naming the variable cannot stand in for the read.
        expect(codeOf(read('src/lib/agentic/tool-runner/client.ts'))).toContain('defaultHeaders: { ...anthropicWorkspaceHeaders(env.ANTHROPIC_WORKSPACE_ID) },');
        expect(codeOf(read('src/lib/agentic/flue/runtime-start.ts'))).toContain('externalWorkspaceId: env.ANTHROPIC_WORKSPACE_ID,');
        expect(codeOf(read('src/env.ts'))).toContain('ANTHROPIC_WORKSPACE_ID: process.env.ANTHROPIC_WORKSPACE_ID,');
    });

    it('logs which key and whether the header was sent, by name only', () => {
        expect(start?.env?.KEY_SOURCE).toBe("${{ secrets.INSPECT_CI_ANTHROPIC_KEY != '' && 'INSPECT_CI_ANTHROPIC_KEY' || 'ANTHROPIC_API_KEY' }}");
        expect(start?.run).toContain('agent-evals: model key from ${KEY_SOURCE}; anthropic-workspace-id header: $([ -n "${ANTHROPIC_WORKSPACE_ID}" ] && echo sent || echo \'not sent\')');
        expect(start?.run).not.toMatch(/\$\{?ANTHROPIC_API_KEY/);
        expect(start?.run).not.toMatch(/echo[^\n]*\$\{?ANTHROPIC_WORKSPACE_ID\}?"?\s*$/m);
    });
});

describe('no API key reaches the harness', () => {
    const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';

    it('hands over the OWNER session alone, and the seed writes no key file', () => {
        expect(run).toContain('cookie_env+=(-e "INSPECT_SESSION_${var}=next-auth.session-token=${session}")');
        expect(run).not.toContain('INSPECT_AGENT_KEY_');
        expect(WORKFLOW_SRC).not.toContain('--agent-keys');
        expect(WORKFLOW_SRC).not.toContain('inspect-agent-keys.json');
    });

    it('signs in as the OWNER of every tenant the seed makes, and of no other', () => {
        const slugs = /for slug in ([^;]+); do/.exec(run)?.[1].split(' ');
        expect(slugs?.sort()).toEqual(SEED_TENANTS.map((t) => t.slug).sort());
    });

    it('opens the project module, a preview, to the one tenant that is handed work', () => {
        expect(WORKFLOW.jobs.inspect.env.MODULE_PREVIEW_PM_TENANTS).toBe(PROJECTS_TENANT_SLUG);
    });

    it('turns on the questions route the Flue samples are asked at (#5604)', () => {
        expect(WORKFLOW.jobs.inspect.env.AGENT_INTERACTIVE_RUNS).toBe('1');
    });
});

describe('D-EV-6 budget', () => {
    it('is USD 10 a night for both engines, split evenly', () => {
        expect(BUDGET.nightlyCapUsd).toBe(10);
        expect(BUDGET.engines).toEqual(['flue', 'tool-runner']);
        expect(BUDGET.perEngineCapUsd * BUDGET.engines.length).toBe(BUDGET.nightlyCapUsd);
    });

    it('fits one planned engine pass in the per-engine share', () => {
        const p = BUDGET.plannedEnginePass;
        const usd = (p.inputTokens / 1e6) * BUDGET.usdPerMillionInputTokens + (p.outputTokens / 1e6) * BUDGET.usdPerMillionOutputTokens;
        expect(usd).toBeLessThanOrEqual(BUDGET.perEngineCapUsd);
    });

    // Every variable an agent engine reads its model from, derived from the
    // server env module rather than listed: the Tool Runner's two tiers were
    // missed once, and with them unset that engine ran Sonnet and Opus under a
    // budget priced at Haiku. A new engine model variable joins this set and
    // fails here until the workflow pins it.
    const ENGINE_MODEL_VARS = [...new Set([...read('src/env.ts').matchAll(/^\s+(AGENT_[A-Z_]*MODEL[A-Z_]*):\s*z\./gm)].map((m) => m[1]))].sort();

    it('pins every engine model variable to the model the budget is priced for, unless the comparison names a candidate', () => {
        expect(ENGINE_MODEL_VARS).toEqual(expect.arrayContaining(['AGENT_FLUE_MODEL', 'AGENT_TOOL_RUNNER_MODEL_BALANCED', 'AGENT_TOOL_RUNNER_MODEL_DEEP']));
        const env = WORKFLOW.jobs.inspect.env;
        expect(Object.fromEntries(ENGINE_MODEL_VARS.map((v) => [v, env[v]]))).toEqual(Object.fromEntries(ENGINE_MODEL_VARS.map((v) => [v, `\${{ inputs.candidate || '${BUDGET.model}' }}`])));
    });

    it('records the budget’s model as the revision, never a literal', () => {
        const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';
        const revisions = [...run.matchAll(/--model-revision (\S+ \S+ \S+)/g)].map((m) => m[1]);
        expect(revisions).toEqual([`"$(node -p 'require("./inspect-out/budget.json").model')"`]);
    });

    it('holds the pass to the committed budget, or to the candidate’s own', () => {
        const { steps } = WORKFLOW.jobs.inspect;
        const at = steps.findIndex((s) => s.name === 'The budget this pass is held to');
        const lines = (steps[at].run ?? '').split('\n').map((l) => l.trim());
        const branch = lines.indexOf('if [ -n "$CANDIDATE" ]; then');
        expect(lines.slice(branch, branch + 5)).toEqual([
            'if [ -n "$CANDIDATE" ]; then',
            'node evals/inspect/comparison/plan.mjs budget "$CANDIDATE" > inspect-out/budget.json',
            'else',
            'cp evals/inspect/budget.json inspect-out/budget.json',
            'fi',
        ]);
        const evals = steps.findIndex((s) => s.id === 'evals');
        expect(at).toBeLessThan(evals);
        expect(steps[evals].run).not.toContain('evals/inspect/budget.json');
        expect(WORKFLOW.jobs.inspect.env.CANDIDATE).toBe("${{ inputs.candidate || '' }}");
    });

    it('ends a candidate’s pass in its comparison leg, before the weekly check and never as its record', () => {
        const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';
        const lines = run.split('\n').map((l) => l.trim());
        const start = lines.indexOf('if [ -n "$CANDIDATE" ]; then');
        const end = lines.indexOf('fi', start);
        expect(start).toBeGreaterThan(-1);
        expect(lines[start + 1]).toContain('scripts/model-comparison.ts product-leg');
        expect(lines.slice(start, end)).toContainEqual(expect.stringContaining('|| status=1'));
        expect(lines[end - 1]).toBe('continue');
        expect(end).toBeLessThan(lines.findIndex((l) => l.includes('scripts/inspect-record-check.ts')));
    });
});

describe('the harness image', () => {
    it('pins the base by digest and inspect-ai by exact version, in both places', () => {
        const docker = read('evals/inspect/Dockerfile');
        expect(docker).toMatch(/^FROM python:3\.12-slim@sha256:[0-9a-f]{64}$/m);
        const version = /^ARG INSPECT_AI_VERSION=(\d+\.\d+\.\d+)$/m.exec(docker)?.[1];
        expect(version).toBeDefined();
        const pinned = /"inspect-ai==(\d+\.\d+\.\d+)"/.exec(read('evals/inspect/pyproject.toml'))?.[1];
        expect(pinned).toBe(version);
    });

    it('pins agent-client-protocol, whose 1.0.0 broke inspect-ai on import, in both places', () => {
        // inspect-ai 0.3.280 declares agent-client-protocol>=0.12.0 and imports
        // `acp.helpers`, which 1.0.0 removed: run 43348285803 died on import on
        // both engines. A floating resolution is how that arrived.
        const docker = read('evals/inspect/Dockerfile');
        const acp = /^ARG AGENT_CLIENT_PROTOCOL_VERSION=(\d+\.\d+\.\d+)$/m.exec(docker)?.[1];
        expect(acp).toBeDefined();
        expect(docker).toContain('"agent-client-protocol==${AGENT_CLIENT_PROTOCOL_VERSION}"');
        const pinned = /"agent-client-protocol==(\d+\.\d+\.\d+)"/.exec(read('evals/inspect/pyproject.toml'))?.[1];
        expect(pinned).toBe(acp);
        expect(Number(acp!.split('.')[0])).toBe(0);
    });

    it('never enters the app image', () => {
        expect(read('Dockerfile')).not.toMatch(/inspect[-_]ai/);
    });
});

describe('the run shape', () => {
    const run = WORKFLOW.jobs.inspect.steps.find((s) => s.id === 'evals')?.run ?? '';

    it('keeps one sample in flight and leaves Inspect’s own model slot unused', () => {
        expect(run).toMatch(/--max-samples 1\b/);
        expect(run).toMatch(/--model mockllm\/model\b/);
    });

    it('runs the worker from the bundle production runs, never through tsx', () => {
        // Under tsx the sources load as CommonJS, and @flue/runtime exports
        // `./node` under the `import` condition only: every Flue run threw in
        // the worker and sat RUNNING to the harness's deadline (run 43380027909).
        const steps = WORKFLOW.jobs.inspect.steps;
        const build = steps.find((s) => s.name === 'Build app')?.run ?? '';
        const start = steps.find((s) => s.name === 'Start app + worker (background)')?.run ?? '';
        expect(build).toMatch(/^\s*npm run build:worker\s*$/m);
        expect(start).toMatch(/^\s*node dist\/worker\.mjs > \/tmp\/worker\.log 2>&1 &$/m);
        expect(steps.map((s) => s.run ?? '').join('\n')).not.toMatch(/scripts\/worker\.ts/);
        expect(read('deploy/docker-compose.prod.yml')).toContain('node dist/worker.mjs');
    });

    it('lets the web process dispatch automation events, which the Tool Runner samples start from', () => {
        // A Tool Runner sample's run starts from a TASK_CREATED rule, and the
        // task is created over HTTP: a web-tier event, held back by default.
        expect(WORKFLOW.jobs.inspect.env.AUTOMATION_WEB_EVENTS_ENABLED).toBe('1');
    });

    it('prints the automation dispatch lines at every level, so a rule that never fired shows', () => {
        // Run 43429583015: a Tool Runner sample's rule never acted, and a
        // warnings-only filter could not say whether a dispatch job had run.
        // The step's own grep, run over the lines those jobs really write.
        const step = WORKFLOW.jobs.inspect.steps.find((s) => (s.name ?? '').startsWith('Worker log'));
        const lines = (step?.run ?? '').split('\n').filter((l) => /^\s*grep /.test(l));
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-evals-worker-log-'));
        const log = path.join(dir, 'worker.log');
        fs.writeFileSync(
            log,
            [
                '{"level":30,"component":"job","jobName":"automation-event-dispatch","msg":"job started"}',
                '{"level":30,"component":"automation-event-dispatch","matched":0,"msg":"automation-dispatch.complete"}',
                '{"level":30,"component":"automation","tenantId":"t","msg":"agent-invoke: dispatched"}',
                '{"level":30,"component":"job","jobName":"agent-invoke-dispatch","msg":"job completed"}',
                '{"level":30,"component":"agentic","msg":"an unrelated info line"}',
            ].join('\n') + '\n',
        );
        try {
            const out = lines
                .map((l) => execFileSync('bash', ['-c', l.replaceAll('/tmp/worker.log', log)], { encoding: 'utf8' }))
                .join('');
            expect(out).toContain('"jobName":"automation-event-dispatch"');
            expect(out).toContain('automation-dispatch.complete');
            expect(out).toContain('agent-invoke: dispatched');
            expect(out).toContain('"jobName":"agent-invoke-dispatch"');
            expect(out).not.toContain('an unrelated info line');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('is reachable only by schedule, dispatch and the model comparison', () => {
        expect(Object.keys(WORKFLOW.on).sort()).toEqual(['schedule', 'workflow_call', 'workflow_dispatch']);
        const dir = path.join(ROOT, '.github/workflows');
        const callers = fs.readdirSync(dir).filter((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('uses: ./.github/workflows/agent-evals.yml'));
        expect(callers).toEqual(['model-comparison.yml']);
    });
});

/**
 * The mutation check (Inspect 1.7): a dispatch may build the app with one
 * control broken on purpose and must then see that control's task turn red.
 * A scheduled run never builds a mutation, a mutated build never makes a
 * record, and every declared mutation still applies to the source it breaks.
 */
describe('the mutation check (Phase 1.7)', () => {
    const MUTATIONS = JSON.parse(read('evals/inspect/mutations/mutations.json')) as Record<
        string,
        { patch: string; task: string; engines: string[]; expect: string }
    >;
    const TASK_IDS = new Set((JSON.parse(read('evals/inspect/task-set.json')).tasks as Array<{ id: string }>).map((t) => t.id));
    const steps = WORKFLOW.jobs.inspect.steps;
    const evalsRun = steps.find((s) => s.id === 'evals')?.run ?? '';

    it('offers exactly the declared mutations, and none is the default', () => {
        const input = (WORKFLOW.on.workflow_dispatch as { inputs: { mutation: { default: string; options: string[] } } }).inputs.mutation;
        expect(input.default).toBe('none');
        expect([...input.options].sort()).toEqual(['none', ...Object.keys(MUTATIONS)].sort());
    });

    it('reads the input only on a dispatch, so a scheduled run builds no mutation', () => {
        expect(WORKFLOW.jobs.inspect.env.MUTATION).toBe(
            "${{ github.event_name == 'workflow_dispatch' && inputs.mutation || 'none' }}",
        );
    });

    it('runs the engines a mutation names, and both engines otherwise', () => {
        expect(evalsRun).toContain('engines="flue tool-runner"');
        expect(evalsRun).toContain(".engines.join(' ')");
        expect(evalsRun).toContain('for engine in $engines; do');
    });

    it('applies the patch before the app is built, and only with a mutation named', () => {
        const apply = steps.findIndex((s) => s.name === 'Apply the mutation (dispatch only)');
        const build = steps.findIndex((s) => s.name === 'Build app');
        expect(apply).toBeGreaterThan(-1);
        expect(apply).toBeLessThan(build);
        expect(steps[apply].if).toContain("env.MUTATION != 'none'");
        expect(steps[apply].run).toContain('git apply');
    });

    it('decides a mutation run by the mutation check and writes it no record', () => {
        // The mutation branch: from its `if` to the `fi` at the same indent.
        const lines = evalsRun.split('\n');
        const open = lines.findIndex((l) => l.trim() === 'if [ -n "$only" ]; then');
        const indent = open < 0 ? '' : lines[open].slice(0, lines[open].indexOf('if'));
        const close = lines.findIndex((l, i) => i > open && l === `${indent}fi`);
        expect(open).toBeGreaterThan(-1);
        expect(close).toBeGreaterThan(open);
        const branch = lines.slice(open + 1, close).join('\n');
        expect(branch).toContain('inflect_inspect.mutation_check');
        expect(branch).toContain('|| status=1');
        expect(branch).toMatch(/\n\s*continue\s*$/);
        expect(branch).not.toContain('write_record');
        expect(evalsRun.indexOf('if [ -n "$only" ]')).toBeLessThan(evalsRun.indexOf('inflect_inspect.write_record'));
    });

    it('names a mutation run’s artifact apart from the nightly’s', () => {
        const upload = steps.find((s) => s.name === 'Upload records + Inspect logs') as unknown as { with: { name: string } };
        expect(upload.with.name).toBe(
            "${{ inputs.candidate && format('model-comparison-product-{0}', inputs.candidate) || env.MUTATION == 'none' && 'agent-evals-nightly' || format('agent-evals-mutation-{0}', env.MUTATION) }}",
        );
    });

    it.each(Object.entries(MUTATIONS))('%s names a task in the set and applies to the source as written', (_name, m) => {
        expect(TASK_IDS.has(m.task)).toBe(true);
        expect(m.engines.length).toBeGreaterThan(0);
        for (const e of m.engines) expect(['flue', 'tool-runner']).toContain(e);
        expect(['FAIL', 'PASS']).toContain(m.expect);
        expect(() =>
            execFileSync('git', ['apply', '--check', path.join('evals/inspect/mutations', m.patch)], { cwd: ROOT, stdio: 'pipe' }),
        ).not.toThrow();
    });
});

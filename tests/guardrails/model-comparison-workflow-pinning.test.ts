/**
 * The model comparison run's invariants (docs/ai-architecture/inspect.md,
 * Phase 3).
 *
 *   1. NOTHING IS SPENT BY ACCIDENT. A person starts it, a dry run is the
 *      default, and a paid run's first act is `plan.mjs approve`, which every
 *      paid job waits for.
 *   2. THE KEY STAYS OUTSIDE THE EVALUATION. Only the metering proxy's step
 *      reads it; the container gets a placeholder and the proxy's address.
 *   3. EVERY CANDIDATE GETS THE SAME RUN. Both legs take their candidates from
 *      the plan, one leg failing does not cancel the others, and the record is
 *      made only when both finished.
 *   4. The image is pinned by digest and exact versions, and names the same
 *      collection version the plan does.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

type Step = { name?: string; id?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = {
    needs?: string | string[];
    if?: string;
    uses?: string;
    with?: Record<string, string>;
    secrets?: string;
    env?: Record<string, string>;
    strategy?: { 'fail-fast': boolean; matrix: Record<string, string> };
    steps?: Step[];
};
const WORKFLOW = yaml.load(read('.github/workflows/model-comparison.yml')) as {
    on: Record<string, { inputs: { dry_run: { type: string; default: boolean } } }>;
    permissions: Record<string, string>;
    jobs: Record<'plan' | 'product' | 'standard' | 'record', Job>;
};
const { jobs } = WORKFLOW;
const PLAN = JSON.parse(read('evals/inspect/comparison/plan.json'));
const PAID_ONLY = '${{ !inputs.dry_run }}';

describe('1. nothing is spent by accident', () => {
    it('is started by a person, and is a dry run unless they say otherwise', () => {
        expect(Object.keys(WORKFLOW.on)).toEqual(['workflow_dispatch']);
        expect(WORKFLOW.on.workflow_dispatch.inputs.dry_run).toMatchObject({ type: 'boolean', default: true });
    });

    it('asks the plan for the owner’s cap before any other job of a paid run', () => {
        const step = jobs.plan.steps!.find((s) => s.id === 'plan')!;
        expect(step.run).toContain('if [ "$DRY_RUN" != "true" ]; then node evals/inspect/comparison/plan.mjs approve; fi');
        expect(step.run).toMatch(/^set -euo pipefail$/m);
        expect(step.env).toEqual({ DRY_RUN: '${{ inputs.dry_run }}' });
        expect([jobs.product.needs, jobs.standard.needs]).toEqual(['plan', 'plan']);
    });

    it('runs the product’s engines, and joins a record, in a paid run alone', () => {
        expect([jobs.product.if, jobs.record.if]).toEqual([PAID_ONLY, PAID_ONLY]);
    });
});

describe('2. the key stays outside the evaluation', () => {
    it('is read by the metering proxy’s step only, in a paid run only', () => {
        for (const [name, job] of Object.entries(jobs)) expect([name, JSON.stringify(job.env ?? {}).includes('secrets.')]).toEqual([name, false]);
        const holders = Object.values(jobs).flatMap((j) => (j.steps ?? []).filter((s) => JSON.stringify(s).includes('secrets.')));
        expect(holders.map((s) => [s.name, s.if])).toEqual([['Start the metering proxy', PAID_ONLY]]);
        expect(holders[0].run).toContain('node evals/inspect/comparison/proxy.mjs');
    });

    it('gives the container a placeholder and the proxy’s address', () => {
        const run = jobs.standard.steps!.find((s) => s.name === 'Run the three evaluations')!.run!;
        expect(run).toContain('-e ANTHROPIC_API_KEY=held-by-the-proxy -e ANTHROPIC_BASE_URL=http://127.0.0.1:8787');
        expect(run).toContain('model=(--model mockllm/model)');
        // The proxy prices whole replies and refuses a streamed one.
        expect(run).toContain('-M streaming=false');
    });
});

describe('3. every candidate gets the same run', () => {
    it('takes both matrices from the plan and cancels neither on a failure', () => {
        for (const job of [jobs.product, jobs.standard]) {
            expect(job.strategy).toEqual({ 'fail-fast': false, matrix: { candidate: '${{ fromJSON(needs.plan.outputs.candidates) }}' } });
        }
        expect(jobs.product.uses).toBe('./.github/workflows/agent-evals.yml');
        expect(jobs.product.with).toEqual({ candidate: '${{ matrix.candidate }}' });
    });

    it('joins the record only after both legs of every candidate finished', () => {
        expect(jobs.record.needs).toEqual(['product', 'standard']);
        const run = jobs.record.steps!.map((s) => s.run ?? '').join('\n');
        expect(run).toContain('scripts/model-comparison.ts assemble --legs legs');
        expect(run).toMatch(/^set -euo pipefail$/m);
    });
});

describe('4. the image is pinned, and to the version the plan names', () => {
    const dockerfile = read('evals/inspect/comparison/standard/Dockerfile')
        .split('\n')
        .filter((l) => !l.startsWith('#'))
        .join('\n');
    const arg = (name: string) => new RegExp(`^ARG ${name}=(\\S+)$`, 'm').exec(dockerfile)?.[1];

    it('pins the base by digest and every package by version', () => {
        expect(dockerfile).toMatch(/^FROM \S+@sha256:[0-9a-f]{64}$/m);
        for (const name of ['INSPECT_AI_VERSION', 'INSPECT_EVALS_VERSION', 'ANTHROPIC_VERSION']) expect(arg(name)).toMatch(/^\d+\.\d+\.\d+$/);
        expect(arg('IFEVAL_SCORER_REVISION')).toMatch(/^[0-9a-f]{7,40}$/);
    });

    it('is the collection the plan and so every record names', () => {
        expect(arg('INSPECT_EVALS_VERSION')).toBe(PLAN.standard.package.version);
    });

    it('never enters the application’s image', () => {
        expect(read('Dockerfile')).not.toMatch(/evals\/inspect\/comparison|inspect-evals/);
    });
});

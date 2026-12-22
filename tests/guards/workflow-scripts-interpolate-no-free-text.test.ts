/**
 * A workflow script takes text through `env:`, never by interpolation.
 *
 * `${{ … }}` inside `run:` or `script:` is substituted into the script's
 * SOURCE before the shell or Node parses it, so a value carrying a quote or a
 * `$(…)` becomes part of the program. A value in `env:` reaches the script as
 * data and stays data.
 *
 * What may be interpolated is the short list below: values GitHub generates
 * from a fixed alphabet, or that this repository wrote in the same file. A
 * step output is not on it, because an output carries whatever was put in it,
 * including a dispatch input. There is no per-file exception.
 */
import {
    compositeActions,
    stepLabel,
    workflowFiles,
    type WorkflowStep,
} from '../helpers/workflows';

/** Generated ids, this repository's own name, matrix literals, and job outcomes. */
const FIXED_ALPHABET: readonly RegExp[] = [
    /^github\.(?:sha|run_id|run_attempt|run_number|repository|repository_owner|event_name|job)$/,
    /^matrix\.[\w.-]+$/,
    /^needs\.[\w-]+\.result$/,
    /^job\.status$/,
    /^runner\.\w+$/,
];

function expressionsIn(source: string): string[] {
    return [...source.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1].trim());
}

/** Every interpolated expression of a step's scripts that could be free text. */
function freeText(step: WorkflowStep): string[] {
    const script = step.with?.script;
    return [step.run ?? '', typeof script === 'string' ? script : '']
        .flatMap(expressionsIn)
        .filter((expression) => !FIXED_ALPHABET.some((allowed) => allowed.test(expression)));
}

interface ScriptStep {
    where: string;
    step: WorkflowStep;
}

function scriptSteps(): ScriptStep[] {
    const fromWorkflows = workflowFiles().flatMap(({ name, workflow }) =>
        Object.entries(workflow.jobs ?? {}).flatMap(([jobId, job]) =>
            (job.steps ?? []).map((step, i) => ({
                where: `${name}:${jobId} ${stepLabel(step, i)}`,
                step,
            })),
        ),
    );
    const fromComposites = compositeActions().flatMap(({ reference, steps }) =>
        steps.map((step, i) => ({ where: `${reference} ${stepLabel(step, i)}`, step })),
    );
    return [...fromWorkflows, ...fromComposites].filter(
        ({ step }) => step.run !== undefined || step.with?.script !== undefined,
    );
}

describe('workflow scripts interpolate no free text', () => {
    it('reads both kinds of script', () => {
        const steps = scriptSteps();
        expect(steps.filter((s) => s.step.run !== undefined).length).toBeGreaterThan(50);
        expect(steps.filter((s) => s.step.with?.script !== undefined).length).toBeGreaterThan(0);
    });

    it('no `run:` or `script:` interpolates a value that could be free text', () => {
        const offenders = scriptSteps().flatMap(({ where, step }) =>
            freeText(step).map((expression) => `${where}: ${expression}`),
        );
        expect(offenders).toEqual([]);
    });

    it('separates a fixed value from free text', () => {
        const refused = [
            'github.event.pull_request.title',
            'github.event.workflow_run.head_branch',
            'github.head_ref',
            'github.ref_name',
            'github.actor',
            'inputs.duration',
            'github.event.inputs.duration',
            'steps.params.outputs.duration',
            'needs.decide.outputs.digest',
            'vars.TARGET',
            'secrets.KEY',
            // An allowed name inside a larger expression is not an allowed one.
            "github.sha || github.event.head_commit.message",
        ];
        const allowed = [
            'github.sha',
            'github.run_id',
            'github.repository',
            'matrix.shard',
            'needs.test.result',
            'job.status',
        ];
        const judge = (expression: string) =>
            freeText({ run: `echo "\${{ ${expression} }}"` }).length === 0;
        expect(refused.filter(judge)).toEqual([]);
        expect(allowed.filter((e) => !judge(e))).toEqual([]);
        expect(freeText({ with: { script: 'const t = `${{ github.head_ref }}`;' } })).toEqual([
            'github.head_ref',
        ]);
    });
});

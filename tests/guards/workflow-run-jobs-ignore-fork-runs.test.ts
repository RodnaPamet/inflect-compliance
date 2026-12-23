/**
 * A workflow that reacts to a finished run asks whose run it was.
 *
 * `workflow_run` starts in this repository's context, with this repository's
 * token, for every matching run, the ones a fork's pull request caused
 * included. Its `branches:` filter compares the head branch by NAME, and a
 * fork may call a branch anything, `main` too. So `branches: [main]` does not
 * mean "this repository's main", and a job that acts on the run has to say so
 * in its own `if:`.
 *
 * Two conditions do: the head repository is this one, or the run came from
 * the merge queue, which only this repository's queue can start.
 *
 * The rule is for a job whose steps READ the run. One that is only woken by it
 * (the queue sweep reads the queue's own state) takes nothing from it.
 */
import { workflowFiles, type Workflow, type WorkflowJob } from '../helpers/workflows';

const OWN_REPOSITORY = 'github.event.workflow_run.head_repository.full_name == github.repository';
const OWN_MERGE_QUEUE = "github.event.workflow_run.event == 'merge_group'";

function reactsToRuns(workflow: Workflow): boolean {
    const on = workflow.on;
    return typeof on === 'object' && on !== null && 'workflow_run' in on;
}

/** `context.payload.workflow_run` in a script, `github.event.workflow_run` anywhere. */
function readsTheRun(job: WorkflowJob): boolean {
    return JSON.stringify(job.steps ?? []).includes('.workflow_run');
}

/**
 * Is one of the two conditions a REQUIRED term? It is when the expression is a
 * conjunction naming it; an `||` anywhere makes it optional, so that is refused
 * rather than interpreted.
 */
function requiresOwnRun(condition: unknown): boolean {
    if (typeof condition !== 'string') return false;
    const expression = condition
        .replace(/^\s*\$\{\{/, '')
        .replace(/\}\}\s*$/, '')
        .replace(/\s+/g, ' ');
    if (expression.includes('||')) return false;
    return expression
        .split('&&')
        .map((term) => term.trim())
        .some((term) => term === OWN_REPOSITORY || term === OWN_MERGE_QUEUE);
}

describe('jobs started by a finished run', () => {
    const population = workflowFiles()
        .filter((w) => reactsToRuns(w.workflow))
        .flatMap(({ name, workflow }) =>
            Object.entries(workflow.jobs ?? {})
                .filter(([, job]) => readsTheRun(job))
                .map(([jobId, job]) => ({ where: `${name}:${jobId}`, job })),
        );

    it('includes the job that reports a failing main', () => {
        expect(population.map((j) => j.where)).toContain('main-ci-failure-notice.yml:notice');
    });

    it('each act only on a run of this repository', () => {
        const unbound = population.filter(({ job }) => !requiresOwnRun(job.if)).map((j) => j.where);
        expect(unbound).toEqual([]);
    });

    it('a branch name or an optional term is not that condition', () => {
        expect(requiresOwnRun(undefined)).toBe(false);
        expect(requiresOwnRun("github.event.workflow_run.head_branch == 'main'")).toBe(false);
        expect(requiresOwnRun(`${OWN_REPOSITORY} || always()`)).toBe(false);
        expect(requiresOwnRun(`\${{ ${OWN_REPOSITORY} && github.event.workflow_run.event != 'pull_request' }}`)).toBe(true);
        expect(requiresOwnRun(`!cancelled() && ${OWN_MERGE_QUEUE}`)).toBe(true);
    });
});

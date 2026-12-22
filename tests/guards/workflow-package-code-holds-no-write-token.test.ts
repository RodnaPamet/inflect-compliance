/**
 * Package code never shares a job with a token that can write.
 *
 * `npm ci` runs the install scripts of every package in the lockfile, and
 * `npx`, `npm run` and `pip install` run what those packages ship. A step
 * boundary does not contain that code: it runs as the user every later step
 * runs as. So the boundary is the job. A job that runs package code holds
 * read scopes only, and what must be written (a pull request, an issue) is
 * written by another job that receives a file and runs no package.
 *
 * Two rules, over every workflow:
 *
 *   1. a job that runs package code has no write scope and mints no App
 *      token. The exceptions are listed below, by equality, each with the
 *      reason it cannot be split;
 *   2. a checkout in a job that can write leaves no credential on disk.
 *
 * A job whose permissions are declared nowhere takes the repository's
 * default, which this file cannot read, so it counts as able to write.
 */
import {
    compositeActions,
    workflowFiles,
    type Permissions,
    type WorkflowJob,
    type WorkflowStep,
} from '../helpers/workflows';

/** What a job that runs package code may still hold, and why. */
const ACCEPTED: Record<string, { holds: string[]; reason: string }> = {
    'release.yml:release': {
        holds: ['app token', 'contents: write', 'issues: write', 'pull-requests: write'],
        reason:
            'semantic-release is itself a package and is what pushes the release. The token is minted ' +
            'after the install, and is given to that one step.',
    },
    'dast.yml:zap-baseline': {
        holds: ['issues: write', 'security-events: write'],
        reason:
            'The ZAP action scans the running app and writes its own findings issue, so the scan and the ' +
            'issue cannot be separated without replacing the action. Neither scope reaches code or an image.',
    },
    'dast-full.yml:zap-full': {
        holds: ['issues: write', 'security-events: write'],
        reason: 'As the nightly baseline: the ZAP action writes its own findings issue.',
    },
};

/**
 * Shell lines, comments dropped and continuations joined. An escaped backtick
 * is a literal one, so what stands between two of them is text a script
 * writes (a commit message, a comment body) and not a command it runs.
 */
function commands(run: string): string[] {
    return run
        .replace(/\\\n/g, ' ')
        .replace(/\\`[^`]*\\`/g, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#'));
}

const NPM_RUNS_A_PACKAGE = /\bnpm\s+(?:exec|x|run|run-script|test|t|start|rebuild)\b/;
const NPM_INSTALLS = /\bnpm\s+(?:ci|install|i|add|update|up|upgrade|dedupe)\b/;
const RUNS_AN_INSTALLED_PACKAGE = /\bnpx\b|(?:^|[\s"'(./])node_modules\/|\b(?:yarn|pnpm|bunx?)\s/;
const PYTHON_INSTALLS = /\bpip[0-9.]*\s+install\b|\bpipx\s+(?:run|install)\b|\buvx?\s/;

/** Does this line install packages with their scripts, or run what they ship? */
function runsPackageCode(line: string): boolean {
    if (NPM_RUNS_A_PACKAGE.test(line) || RUNS_AN_INSTALLED_PACKAGE.test(line)) return true;
    if (PYTHON_INSTALLS.test(line)) return true;
    return NPM_INSTALLS.test(line) && !/\s--ignore-scripts\b/.test(line);
}

const compositesThatRunPackages = new Set(
    compositeActions()
        .filter((action) => action.steps.some((s) => commands(s.run ?? '').some(runsPackageCode)))
        .map((action) => action.reference),
);

function stepRunsPackageCode(step: WorkflowStep): boolean {
    if (step.uses && compositesThatRunPackages.has(step.uses)) return true;
    return commands(step.run ?? '').some(runsPackageCode);
}

/** The write scopes a job's token carries. A job block replaces the workflow's. */
function writeScopes(workflow: Permissions | undefined, job: Permissions | undefined): string[] {
    const effective = job ?? workflow;
    if (effective === undefined) return ['undeclared'];
    if (typeof effective === 'string') return effective === 'write-all' ? ['write-all'] : [];
    return Object.entries(effective)
        .filter(([, access]) => access === 'write')
        .map(([scope]) => `${scope}: write`)
        .sort();
}

function mintsAppToken(job: WorkflowJob): boolean {
    return (job.steps ?? []).some((s) => s.uses?.startsWith('actions/create-github-app-token@'));
}

interface JobAuthority {
    where: string;
    job: WorkflowJob;
    holds: string[];
}

function jobs(): JobAuthority[] {
    return workflowFiles().flatMap(({ name, workflow }) =>
        Object.entries(workflow.jobs ?? {}).map(([jobId, job]) => ({
            where: `${name}:${jobId}`,
            job,
            holds: [
                ...(mintsAppToken(job) ? ['app token'] : []),
                ...writeScopes(workflow.permissions, job.permissions),
            ],
        })),
    );
}

const isCheckout = (step: WorkflowStep) => step.uses?.startsWith('actions/checkout@') ?? false;

describe('package code never shares a job with a token that can write', () => {
    it('finds both kinds of job, so neither rule passes on an empty population', () => {
        expect(compositesThatRunPackages).toContain('./.github/actions/setup-node-prisma');
        const all = jobs();
        expect(
            all.filter((j) => (j.job.steps ?? []).some(stepRunsPackageCode)).length,
        ).toBeGreaterThan(10);
        expect(all.filter((j) => j.holds.length > 0).length).toBeGreaterThan(5);
    });

    it('a job that runs package code holds no write scope and no App token', () => {
        const held = Object.fromEntries(
            jobs()
                .filter((j) => j.holds.length > 0 && (j.job.steps ?? []).some(stepRunsPackageCode))
                .map((j) => [j.where, j.holds]),
        );
        const accepted = Object.fromEntries(
            Object.entries(ACCEPTED).map(([where, { holds }]) => [where, holds]),
        );
        expect(held).toEqual(accepted);
    });

    it('a checkout in a job that can write leaves no credential on disk', () => {
        const persisted = jobs()
            .filter((j) => j.holds.length > 0)
            .filter((j) =>
                (j.job.steps ?? [])
                    .filter(isCheckout)
                    .some((s) => s.with?.['persist-credentials'] !== false),
            )
            .map((j) => `${j.where} (${j.holds.join(', ')})`);
        expect(persisted).toEqual([]);
    });

    it('no checkout is handed a token of its own', () => {
        // The default token follows the job's permissions, so the two rules
        // above bound it. A token passed by hand answers to neither.
        const handed = jobs()
            .filter((j) => (j.job.steps ?? []).filter(isCheckout).some((s) => s.with?.token !== undefined))
            .map((j) => j.where);
        expect(handed).toEqual([]);
    });

    it('recognises the commands that run package code', () => {
        const cases: [string, boolean][] = [
            ['npm ci', true],
            ['if npm ci; then exit 0; fi', true],
            ['npm install -g npm@12.0.1', true],
            ['npm update undici', true],
            ['npm update --package-lock-only undici', true],
            ['npm run lint', true],
            ['npx jest', true],
            ['./node_modules/.bin/prisma generate', true],
            ['node node_modules/jest/bin/jest.js', true],
            ['pip install garak==0.13', true],
            ['npm update --package-lock-only --ignore-scripts undici', false],
            ['npm ci --ignore-scripts', false],
            ['npm audit --omit=dev', false],
            ['npm view undici version', false],
            ['node scripts/audit-gate.mjs', false],
            ['git push origin main', false],
        ];
        expect(cases.map(([line]) => [line, runsPackageCode(line)])).toEqual(cases);
        // An install without scripts is harmless until something it installed runs.
        expect(
            [{ run: 'npm ci --ignore-scripts\nnpx semantic-release' }].map(stepRunsPackageCode),
        ).toEqual([true]);
        expect(
            [{ run: 'gh pr create --body "\\`npm ci\\` ran"' }, { run: 'gh pr create --body "`npm ci`"' }].map(
                stepRunsPackageCode,
            ),
        ).toEqual([false, true]);
    });

    it('reads a job block as replacing the workflow block, and silence as a write', () => {
        expect(writeScopes({ contents: 'write' }, { contents: 'read' })).toEqual([]);
        expect(writeScopes({ contents: 'read' }, { issues: 'write' })).toEqual(['issues: write']);
        expect(writeScopes({ contents: 'write' }, undefined)).toEqual(['contents: write']);
        expect(writeScopes('write-all', undefined)).toEqual(['write-all']);
        expect(writeScopes(undefined, undefined)).toEqual(['undeclared']);
        expect(writeScopes('read-all', undefined)).toEqual([]);
    });
});

/**
 * A job that publishes restores no cache.
 *
 * An Actions cache saved on `main` can be read by every other job on `main`,
 * and any of those jobs can save one. So a job that restores a cache takes in
 * bytes that some other job left there: a build layer, a package, or the
 * binary of the scanner that decides whether the image may ship. The jobs
 * below hand their result straight to users, so what they build from is what
 * they fetched themselves: the checkout, and downloads pinned by a hash or a
 * version.
 *
 * PUBLISHING means a job that holds `packages: write` (it pushes an image) or
 * runs `semantic-release` (it cuts a version and pushes to `main`). A job that
 * only opens a pull request is not one: its result is built and tested again.
 *
 * Several actions cache unless told not to, so a step that says nothing about
 * a cache is not proof there is none. `CACHE_RULES` therefore lists every
 * action these jobs use, and one that is not listed fails until somebody has
 * read what it caches.
 *
 * Saving a cache is not restoring one, and is not refused here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as yaml from 'js-yaml';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

interface Step {
    name?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
}
type Permissions = string | Record<string, string>;
interface Job {
    uses?: string;
    steps?: Step[];
    permissions?: Permissions;
}
interface Workflow {
    permissions?: Permissions;
    jobs?: Record<string, Job>;
}

/** YAML gives `false` or `"false"`, and an action receives the same text for both. */
const isOff = (value: unknown): boolean => String(value) === 'false';

/** What each action must say for it to restore nothing. `null` means it does. */
const CACHE_RULES: Record<string, (inputs: Record<string, unknown>) => string | null> = {
    'actions/checkout': () => null,
    'actions/create-github-app-token': () => null,
    'docker/login-action': () => null,
    'docker/metadata-action': () => null,
    // Uses the runner's own buildx unless `version` asks for another one, and
    // only a buildx it downloads goes through the cache.
    'docker/setup-buildx-action': (w) =>
        w.version === undefined || isOff(w['cache-binary']) ? null : 'a downloaded buildx needs `cache-binary: false`',
    'docker/build-push-action': (w) =>
        w['cache-from'] === undefined ? null : '`cache-from` builds on layers another job saved',
    // `package-manager-cache` is on by default, and starts caching the day
    // package.json names npm in `packageManager`.
    'actions/setup-node': (w) => {
        if (w.cache !== undefined && w.cache !== '') return '`cache` restores the npm cache';
        return isOff(w['package-manager-cache']) ? null : 'needs `package-manager-cache: false`';
    },
    // `cache` is on by default and covers the Trivy binary as well as its
    // vulnerability database.
    'aquasecurity/trivy-action': (w) =>
        isOff(w.cache) ? null : 'needs `cache: "false"`: it restores the scanner itself',
};

function publishes(job: Job, wf: Workflow): boolean {
    const permissions = job.permissions ?? wf.permissions;
    const writesPackages =
        typeof permissions === 'string' ? permissions === 'write-all' : permissions?.packages === 'write';
    const releases = (job.steps ?? []).some((s) => /\bnpx\s+semantic-release\b/.test(s.run ?? ''));
    return writesPackages || releases;
}

function complaintsOf(job: Job): string[] {
    if (job.uses !== undefined) return [`calls \`${job.uses}\`, whose steps are not read here`];
    return (job.steps ?? []).flatMap((step, index) => {
        const name = step.name ?? step.uses ?? `step ${index}`;
        if (step.uses === undefined) {
            return /--cache-from\b/.test(step.run ?? '') ? [`"${name}": \`--cache-from\` builds on layers another job saved`] : [];
        }
        const rule = CACHE_RULES[step.uses.split('@')[0]];
        if (rule === undefined) return [`"${name}": \`${step.uses}\` is not in CACHE_RULES`];
        const complaint = rule(step.with ?? {});
        return complaint === null ? [] : [`"${name}": ${complaint}`];
    });
}

const publishingJobs = repoRelativeFiles()
    .filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
    .flatMap((file) => {
        const wf = yaml.load(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')) as Workflow;
        return Object.entries(wf.jobs ?? {})
            .filter(([, job]) => publishes(job, wf))
            .map(([id, job]) => ({ id: `${path.basename(file)}:${id}`, job }));
    });

describe('a job that publishes restores no cache', () => {
    it('finds the image publish and the release', () => {
        expect(publishingJobs.map((j) => j.id)).toEqual(
            expect.arrayContaining(['ghcr-publish.yml:build-push', 'release.yml:release']),
        );
    });

    it.each(publishingJobs.map((j) => [j.id, j.job] as const))('%s', (_id, job) => {
        expect(complaintsOf(job)).toEqual([]);
    });
});

describe('what counts as publishing', () => {
    const steps: Step[] = [{ run: 'npx semantic-release' }];

    it.each<[string, Job, Workflow, boolean]>([
        ['packages: write on the job', { permissions: { packages: 'write' } }, {}, true],
        ['packages: write on the workflow', {}, { permissions: { packages: 'write' } }, true],
        ['write-all', {}, { permissions: 'write-all' }, true],
        ['semantic-release', { steps }, { permissions: { contents: 'write' } }, true],
        ['a job that narrows the workflow', { permissions: { contents: 'read' } }, { permissions: 'write-all' }, false],
        ['packages: read', { permissions: { packages: 'read' } }, {}, false],
    ])('%s', (_label, job, wf, expected) => {
        expect(publishes(job, wf)).toBe(expected);
    });
});

describe('what is refused', () => {
    it.each<[string, Step]>([
        ['a build layer cache', { uses: 'docker/build-push-action@v7', with: { 'cache-from': 'type=gha' } }],
        ['a layer cache on the command line', { run: 'docker buildx build --cache-from type=gha .' }],
        ['the npm cache', { uses: 'actions/setup-node@v7', with: { cache: 'npm', 'package-manager-cache': false } }],
        ['setup-node left to its default', { uses: 'actions/setup-node@v7', with: { 'node-version': '24' } }],
        ['trivy left to its default', { uses: 'aquasecurity/trivy-action@v0.36.0', with: { 'exit-code': '1' } }],
        ['a buildx fetched through the cache', { uses: 'docker/setup-buildx-action@v4', with: { version: 'v0.39.1' } }],
        ['the cache action', { uses: 'actions/cache@v5', with: { path: '~/.npm', key: 'k' } }],
        ['a local action nobody read', { uses: './.github/actions/setup-node-prisma' }],
    ])('%s', (_label, step) => {
        expect(complaintsOf({ steps: [step] })).toHaveLength(1);
    });

    it('a reusable workflow', () => {
        expect(complaintsOf({ uses: './.github/workflows/other.yml' })).toHaveLength(1);
    });
});

describe('what is accepted', () => {
    it.each<[string, Step]>([
        ['a build with no cache', { uses: 'docker/build-push-action@v7', with: { push: false } }],
        ['a build that only saves one', { uses: 'docker/build-push-action@v7', with: { 'cache-to': 'type=gha' } }],
        ['the runner’s own buildx', { uses: 'docker/setup-buildx-action@v4' }],
        ['setup-node with caching off', { uses: 'actions/setup-node@v7', with: { 'package-manager-cache': false } }],
        ['trivy with caching off', { uses: 'aquasecurity/trivy-action@v0.36.0', with: { cache: 'false' } }],
        ['a plain command', { run: 'npm ci' }],
    ])('%s', (_label, step) => {
        expect(complaintsOf({ steps: [step] })).toEqual([]);
    });
});

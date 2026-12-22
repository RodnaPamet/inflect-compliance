/**
 * An action somebody else publishes runs at the commit that was reviewed.
 *
 * A tag or a branch is a name its owner can move, and a workflow step runs
 * whatever the name points at when the job starts, with that job's token,
 * secrets and registry sessions. A full commit SHA cannot be moved. The
 * version goes in a comment on the same line, where Dependabot reads it: its
 * `github-actions` updater rewrites the SHA and the comment together.
 *
 * `actions/*` and `github/*` are GitHub's own, published by the party that
 * runs the workflow, and stay on a version tag. A local action (`./…`) is
 * this repository's code. There is no other exception.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as yaml from 'js-yaml';

import { REPO_ROOT } from '../helpers/repo-files';
import { compositeActions, workflowFiles } from '../helpers/workflows';

const PLATFORM_OWNERS = new Set(['actions', 'github']);

interface ActionUse {
    where: string;
    reference: string;
}

/** Every `uses:` in the repository: workflow steps, whole jobs, composite steps. */
function actionUses(): ActionUse[] {
    const uses: ActionUse[] = [];
    for (const { name, workflow } of workflowFiles()) {
        for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
            if (job.uses) uses.push({ where: `${name}:${jobId}`, reference: job.uses });
            for (const step of job.steps ?? []) {
                if (step.uses) uses.push({ where: `${name}:${jobId}`, reference: step.uses });
            }
        }
    }
    for (const { reference, steps } of compositeActions()) {
        for (const step of steps) {
            if (step.uses) uses.push({ where: reference, reference: step.uses });
        }
    }
    return uses;
}

function isThirdParty(reference: string): boolean {
    if (reference.startsWith('./')) return false;
    return !PLATFORM_OWNERS.has(reference.split('/')[0]);
}

/** `owner/repo@<40 hex>`, or a container image by digest. */
function isPinned(reference: string): boolean {
    if (reference.startsWith('docker://')) return /@sha256:[0-9a-f]{64}$/.test(reference);
    return /@[0-9a-f]{40}$/.test(reference);
}

/** The `uses:` lines of a file, with whatever comment follows each one. */
function usesLines(text: string): { reference: string; comment: string }[] {
    return text
        .split('\n')
        .map((line) => /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)["']?\s*(?:#\s*(.*))?$/.exec(line))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ reference: m[1], comment: (m[2] ?? '').trim() }));
}

describe('third-party actions run at a reviewed commit', () => {
    it('reads a population that contains the actions this repository uses', () => {
        const owners = new Set(actionUses().map((u) => u.reference.split('/')[0]));
        // Both sides of the rule are present, so neither assertion below can
        // pass because there was nothing to judge.
        expect(owners.has('actions')).toBe(true);
        expect(actionUses().filter((u) => isThirdParty(u.reference)).length).toBeGreaterThan(0);
    });

    it('every third-party `uses:` names a full commit SHA', () => {
        const movable = actionUses()
            .filter((u) => isThirdParty(u.reference) && !isPinned(u.reference))
            .map((u) => `${u.where} uses ${u.reference}`);
        expect(movable).toEqual([]);
    });

    it('every pinned `uses:` says which version the commit is', () => {
        const files = [
            ...workflowFiles().map((w) => w.file),
            ...compositeActions().map((a) => a.file),
        ];
        const lines = files.flatMap((file) =>
            usesLines(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')).map((l) => ({
                file,
                ...l,
            })),
        );
        // The line reader sees what the YAML parser sees, or a `uses:` written
        // in a form it cannot read would escape this rule.
        expect(lines.map((l) => l.reference).sort()).toEqual(
            actionUses()
                .map((u) => u.reference)
                .sort(),
        );
        const unlabelled = lines
            .filter((l) => isThirdParty(l.reference) && !/^v\d+\.\d+\.\d+$/.test(l.comment))
            .map((l) => `${l.file}: ${l.reference} (comment: "${l.comment}")`);
        expect(unlabelled).toEqual([]);
    });

    it('one action has one pin across the repository', () => {
        // Two commits of one action is a half-finished update: the older one
        // keeps running somewhere after the newer one was reviewed.
        const pins = new Map<string, Set<string>>();
        for (const { reference } of actionUses().filter((u) => isThirdParty(u.reference))) {
            const [action, ref] = reference.split('@');
            pins.set(action, (pins.get(action) ?? new Set<string>()).add(ref));
        }
        const split = [...pins]
            .filter(([, refs]) => refs.size > 1)
            .map(([action, refs]) => `${action}: ${[...refs].join(', ')}`);
        expect(split).toEqual([]);
    });

    it('Dependabot updates the pins', () => {
        const config = yaml.load(
            fs.readFileSync(path.join(REPO_ROOT, '.github/dependabot.yml'), 'utf8'),
        ) as { updates?: { 'package-ecosystem'?: string; directory?: string; directories?: string[] }[] };
        const directories = (config.updates ?? [])
            .filter((u) => u['package-ecosystem'] === 'github-actions')
            .flatMap((u) => [...(u.directories ?? []), ...(u.directory ? [u.directory] : [])]);
        // `/` is how Dependabot names `.github/workflows`.
        expect(directories).toEqual(expect.arrayContaining(['/', '/.github/actions/*']));
    });

    it('tells a movable reference from a pinned one', () => {
        const sha = 'a'.repeat(40);
        const cases: [string, boolean, boolean][] = [
            ['actions/checkout@v7', false, false],
            ['github/codeql-action/analyze@v4', false, false],
            ['./.github/actions/setup-node-prisma', false, false],
            [`docker/login-action@${sha}`, true, true],
            ['docker/login-action@v4', true, false],
            ['docker/login-action@v4.8.0', true, false],
            ['docker/login-action@main', true, false],
            [`docker/login-action@${sha.slice(0, 12)}`, true, false],
            // An owner that only starts like GitHub's is somebody else.
            ['actions-rs/toolchain@v1', true, false],
            ['docker://alpine:3.20', true, false],
            [`docker://alpine@sha256:${'b'.repeat(64)}`, true, true],
        ];
        expect(cases.map(([r]) => [r, isThirdParty(r), isPinned(r)])).toEqual(
            cases.map(([r, third, pinned]) => [r, third, r.startsWith('./') ? false : pinned]),
        );
    });
});

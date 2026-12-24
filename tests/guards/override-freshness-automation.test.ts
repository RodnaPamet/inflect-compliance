/**
 * The dependency-drift automation moves the LAGGING class and nothing else.
 *
 * ─── Why it exists ──────────────────────────────────────────────────
 *
 * `scripts/check-override-freshness.mjs` reports seven classes of finding,
 * and only ONE of them is mechanical: `lagging` means the lockfile sits on
 * an older version than a range the override ALREADY declares, so moving it
 * changes no floor and decides nothing. The job filed that same issue three
 * times in a fortnight — #5861, #6061 and #6176 — somebody ran
 * `npm update <names>` and committed the lockfile all three times, so
 * `.github/workflows/override-freshness.yml` now opens the pull request
 * itself (#6176, which is the third of those).
 *
 * Every OTHER class is a decision and stays in the tracking issue: a stale
 * floor needs somebody to judge whether the fix moved past a pinned major
 * (and has a `FLOOR-STALE-UNTIL` deferral mechanism of its own), an
 * `empty-range` override is inert, and a misstated advisory is a claim about
 * a security fact. An automation that widened to those would be raising the
 * floor in `package.json` — a security decision — on a schedule.
 *
 * ─── What this guard holds, that a green run cannot show ────────────
 *
 * A weekly job that opens a pull request is invisible when it works and
 * invisible when it quietly starts doing more. The things that must stay
 * true are each one careless edit away:
 *
 *   - the package list comes from the `lagging` filter and nowhere else;
 *   - `package-lock.json` is the only file it will push;
 *   - its refusals can still fire — a re-check that cannot vouch for its
 *     own registry read, a version younger than the minimum release age
 *     (`tests/unit/release-age.test.ts` holds the rule itself), and a
 *     production audit that got worse;
 *   - it never force-pushes without a lease naming the sha it fetched;
 *   - the job that resolves packages can write nothing, and the job that
 *     writes resolves no package;
 *   - it AUTO-merges and never merges: `--auto` waits on the required checks,
 *     `--admin` would bypass them. That one matters more than the rest, because
 *     main carries no `pull_request` rule (so no review stands in the way) and
 *     this repo deploys from main with no staging stage — the required checks
 *     ARE the gate between this cron and production.
 *
 * Parsed as YAML and asserted per step, so every assertion is on a value
 * rather than on a substring of the whole file.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

type Step = {
    name?: string;
    uses?: string;
    if?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
    run?: string;
};
type Job = {
    needs?: string | string[];
    if?: string;
    permissions?: Record<string, string>;
    outputs?: Record<string, string>;
    steps: Step[];
};

/** A step's script, wherever it lives: `run:` for a shell step, `with.script` for github-script. */
const scriptOf = (s: Step): string =>
    s.run ?? (typeof s.with?.script === 'string' ? s.with.script : '');

/**
 * A step's EXECUTABLE lines, whole-line shell comments removed.
 *
 * Needed for every "this flag must never appear" assertion, because the
 * workflow explains in prose why `--admin` must not be there — and a guard
 * that read the raw script would fire on the explanation while still missing
 * nothing real. A comment naming a forbidden flag is a scar, not a wound; a
 * trailing comment on a live line is not stripped, which errs towards firing.
 */
const codeOf = (s: Step): string =>
    scriptOf(s)
        .split('\n')
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');

const WORKFLOW = '.github/workflows/override-freshness.yml';
const source = fs.readFileSync(path.join(process.cwd(), WORKFLOW), 'utf8');
const wf = yaml.load(source) as {
    on?: Record<string, unknown>;
    permissions?: Record<string, string>;
    jobs: Record<string, Job>;
};

/** The job that decides the new lockfile, and the one that opens the pull request for it. */
const update = () => {
    const job = wf.jobs.update;
    expect(job).toBeDefined();
    return job;
};
const propose = () => {
    const job = wf.jobs.propose;
    expect(job).toBeDefined();
    return job;
};
/** One step by name, so an assertion reads that step's own script. */
const step = (job: Job, name: string): Step => {
    const found = job.steps.filter((s) => s.name === name);
    expect(found).toHaveLength(1);
    return found[0];
};
/** The one step whose script contains a marker, named for the failure message. */
const stepRunning = (job: Job, marker: string): Step => {
    const found = job.steps.filter((s) => scriptOf(s).includes(marker));
    if (found.length !== 1) {
        throw new Error(
            `expected exactly one step running \`${marker}\`, found ${found.length}: `
                + job.steps.map((s) => s.name ?? s.uses).join(', '),
        );
    }
    return found[0];
};

/**
 * The body of the one `node -e "…"` call in a step's script, read by its own
 * lines rather than by a span, so the extraction cannot silently reach past
 * the closing quote into the rest of the shell script.
 */
function nodeJudgement(s: Step): string {
    const lines = scriptOf(s).split('\n');
    const start = lines.findIndex((l) => l.trim().endsWith('node -e "'));
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => l.trim() === '"');
    expect(end).toBeGreaterThan(0);
    return rest.slice(0, end).join('\n');
}

/**
 * RUN a judgement over fixture files, the way the job runs it.
 *
 * Reading the script for its filter is not enough, and the gap was real: with
 * the whole `if (skipped.length) { … }` body emptied, every text assertion in
 * this file still passed — the filter was still spelled out, it just decided
 * nothing. A refusal that cannot be shown to fire is not a refusal.
 */
function verdictOf(
    body: string,
    files: Record<string, unknown>,
): { status: number; out: string; wrote: Record<string, string> } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'override-freshness-'));
    try {
        for (const [name, value] of Object.entries(files)) {
            fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
        }
        const r = spawnSync(process.execPath, ['-e', body], { cwd: dir, encoding: 'utf8' });
        // Read back BEFORE the directory goes: a lazy reader would be called
        // after the `finally` and report ENOENT for a file that was written.
        const wrote: Record<string, string> = {};
        for (const name of fs.readdirSync(dir)) {
            if (!(name in files)) wrote[name] = fs.readFileSync(path.join(dir, name), 'utf8');
        }
        return { status: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, wrote };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const audits = (before: Record<string, number>, after: Record<string, number>) => ({
    'audit-before.json': { metadata: { vulnerabilities: before } },
    'audit-after.json': { metadata: { vulnerabilities: after } },
});
const vulns = (critical: number, high: number, moderate: number, low: number) => ({
    critical,
    high,
    moderate,
    low,
});

describe('the automation is scoped to the lagging class', () => {
    it('derives the package list from the lagging filter and nothing else', () => {
        const check = step(wf.jobs.freshness, 'Check override freshness');
        // The `names` output is what the update job moves. Every other output
        // of this step is a COUNT for the issue body; this one is a list of
        // packages a later job runs a command over, so what it filters on is
        // the whole scope of the automation.
        const namesOutput = (check.run ?? '').split('echo "names=')[1] ?? '';
        expect(namesOutput).toContain("x.level==='lagging'");
        for (const decided of ['floor', 'advisory', 'empty-range', 'outside', 'unanalysable']) {
            expect(namesOutput.split('>> "$GITHUB_OUTPUT"')[0]).not.toContain(decided);
        }
        expect(wf.jobs.freshness.outputs?.names).toBe('${{ steps.check.outputs.names }}');
        expect(wf.jobs.freshness.outputs?.lagging).toBe('${{ steps.check.outputs.lagging }}');
    });

    it('runs at all only when something is lagging AND named', () => {
        // Two terms, because a count with no names would run `npm update`
        // with no package list — which updates the WHOLE tree.
        expect(update().if).toContain("needs.freshness.outputs.lagging != '0'");
        expect(update().if).toContain("needs.freshness.outputs.names != ''");
    });

    it('passes the lagging names, and only those, to npm update', () => {
        const move = step(update(), 'Move the lagging entries');
        expect(move.env?.NAMES).toBe('${{ needs.freshness.outputs.names }}');
        // The whole command, equal rather than contained: one with no names
        // moves every dependency the ranges permit, one without
        // `--package-lock-only` or `--ignore-scripts` runs package code, and
        // one without `--before` takes a release published this morning.
        expect(codeOf(move).split('\n').filter((l) => l.trim().startsWith('npm '))).toEqual([
            'npm update --package-lock-only --ignore-scripts --before="$CUTOFF" $NAMES',
        ]);
        expect(move.env?.CUTOFF).toBe('${{ needs.freshness.outputs.cutoff }}');
    });

    it('never reaches for a command that decides something', () => {
        // `audit fix` can take a major; `install <pkg>@latest` and `--save`
        // write `package.json`, which is where the floors live.
        const scripts = Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => codeOf(s)));
        for (const forbidden of ['npm audit fix', 'npm install', 'npm i ', '--save', '@latest', 'npm-check-updates', 'ncu ']) {
            expect(scripts.filter((s) => s.includes(forbidden))).toEqual([]);
        }
    });
});

describe('the lockfile is the only file it will push', () => {
    it('refuses when anything else moved', () => {
        const guard = stepRunning(update(), 'git diff --name-only');
        // Equality, not a "does it contain the lockfile" test: `npm update`
        // writing `package.json` too is a floor move, and this job is not
        // allowed to make one.
        expect(guard.run).toContain('if [ "$changed" != "package-lock.json" ]');
        expect(guard.run).toContain('exit 1');
    });

    it('checks it again in the job that pushes', () => {
        const take = stepRunning(propose(), 'git diff --name-only');
        expect(take.run).toContain('cp proposal/package-lock.json package-lock.json');
        expect(take.run).toContain('if [ "$changed" != "package-lock.json" ]');
        expect(take.run).toContain('exit 1');
        const order = propose().steps;
        expect(order.indexOf(take)).toBeLessThan(order.indexOf(step(propose(), 'Mint release-bot token')));
    });

    it('stages only the lockfile', () => {
        const pr = step(propose(), 'Open or update the pull request');
        expect(pr.run).toContain('git add package-lock.json');
        expect(pr.run).not.toMatch(/git add\s+(-A|--all|\.)\b/);
        expect(pr.run).not.toContain('git commit -a');
    });

    it('does nothing at all when npm update moved no entry', () => {
        // An empty diff is not a failure and not a pull request: the finding
        // was real when the issue was written and is not real now.
        const guard = stepRunning(update(), 'git diff --name-only');
        const lines = (guard.run ?? '').split('\n').map((l) => l.trim());
        // `moved` is said once, last, after both ways out of the step.
        expect(lines.filter((l) => l.includes('moved='))).toEqual(['echo "moved=true" >> "$GITHUB_OUTPUT"']);
        expect(lines.indexOf('echo "moved=true" >> "$GITHUB_OUTPUT"')).toBeGreaterThan(lines.lastIndexOf('fi'));
        expect(update().outputs?.moved).toBe(`\${{ steps.${(guard as { id?: string }).id}.outputs.moved }}`);
        expect(propose().if).toBe("needs.update.outputs.moved == 'true'");
        expect(propose().needs).toContain('update');
    });
});

describe('its refusals can still fire', () => {
    const recheck = () => nodeJudgement(stepRunning(update(), 'registry lookup failed'));
    const auditGate = () =>
        nodeJudgement(step(update(), 'Production audit after, and refuse a worse one'));

    it('passes a re-check that cleared every lagging entry', () => {
        expect(verdictOf(recheck(), { 'after.json': [] }).status).toBe(0);
    });

    it('REFUSES a re-check whose registry read was rate-limited', () => {
        // The whole workflow exists because a clean report can mean "nothing
        // is behind" OR "nothing was read", and the second reads as the first.
        const v = verdictOf(recheck(), {
            'after.json': [
                { level: 'skip', name: 'minimatch', note: 'registry lookup failed: 429' },
            ],
        });
        expect(v.status).toBe(1);
        expect(v.out).toContain('Freshness re-check skipped a package');
        expect(v.out).toContain('minimatch');
    });

    it('REFUSES a re-check that still finds something lagging', () => {
        const v = verdictOf(recheck(), {
            'after.json': [
                { level: 'lagging', name: 'tar-fs', locked: '3.1.0', newestInRange: '3.1.1' },
            ],
        });
        expect(v.status).toBe(1);
        expect(v.out).toContain('Still lagging after npm update');
    });

    it('passes an advisory skip and a floor finding, which are decisions', () => {
        // Scoping, asserted as behaviour: those classes stay in the tracking
        // issue, so they must not stop a lockfile move. A gate that refused
        // them would refuse every run whose advisory API was throttled.
        expect(
            verdictOf(recheck(), {
                'after.json': [
                    { level: 'skip', name: 'x', note: 'advisory lookup failed: 500' },
                    { level: 'floor', name: 'y', spec: '^1.0.0' },
                    { level: 'outside', name: 'z' },
                ],
            }).status,
        ).toBe(0);
    });

    it('passes a production audit that is unchanged or better', () => {
        expect(verdictOf(auditGate(), audits(vulns(0, 1, 2, 3), vulns(0, 1, 2, 3))).status).toBe(0);
        expect(verdictOf(auditGate(), audits(vulns(0, 1, 2, 3), vulns(0, 0, 2, 3))).status).toBe(0);
    });

    it('REFUSES a production audit that got worse at ANY severity', () => {
        // Each severity on its own, because a bump that trades one away for
        // another must not pass by keeping the total level.
        for (const [label, after] of [
            ['critical', vulns(1, 0, 0, 0)],
            ['high', vulns(0, 1, 0, 0)],
            ['moderate', vulns(0, 0, 1, 0)],
            ['low', vulns(0, 0, 0, 1)],
        ] as const) {
            const v = verdictOf(auditGate(), audits(vulns(0, 0, 0, 0), after));
            expect({ label, status: v.status }).toEqual({ label, status: 1 });
            expect(v.out).toContain('Production audit got worse');
        }
    });

    it('records the before-and-after reading the pull request quotes', () => {
        const v = verdictOf(auditGate(), audits(vulns(0, 1, 3, 2), vulns(0, 0, 3, 2)));
        expect(v.status).toBe(0);
        // The PR body quotes this file, so a reader sees what the bump did to
        // the production tree rather than being asked to take it on trust.
        expect(v.wrote['audit-line.txt']).toBe(
            'critical 0 -> 0, high 1 -> 0, moderate 3 -> 3, low 2 -> 2',
        );
    });

    it('judges the age of everything the move brought in, against one instant', () => {
        // The list of versions and the rule are the script's; what the
        // workflow owes it is main's lockfile to compare with, and the cutoff
        // the report used, so a release cannot turn old enough in between.
        const age = stepRunning(update(), 'node scripts/check-lockfile-release-age.mjs');
        expect(codeOf(age).trim().split('\n')).toEqual([
            'git show HEAD:package-lock.json > lock-before.json',
            'node scripts/check-lockfile-release-age.mjs lock-before.json package-lock.json',
        ]);
        const cutoff = '${{ needs.freshness.outputs.cutoff }}';
        expect(age.env?.PUBLISHED_BEFORE).toBe(cutoff);
        expect(stepRunning(update(), 'registry lookup failed').env?.PUBLISHED_BEFORE).toBe(cutoff);
        expect(step(wf.jobs.freshness, 'Check override freshness').env?.PUBLISHED_BEFORE)
            .toBe('${{ steps.cutoff.outputs.cutoff }}');
        expect(wf.jobs.freshness.outputs?.cutoff).toBe('${{ steps.cutoff.outputs.cutoff }}');
    });

    it('measures production dependencies, before and after the move', () => {
        // Behaviour cannot show it: a dev-only advisory is not a reason to
        // refuse. Both read the lockfile, which is the thing being compared.
        const audits = update().steps.flatMap((s) =>
            codeOf(s).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('npm audit')));
        expect(audits).toEqual([
            'npm audit --package-lock-only --omit=dev --json > audit-before.json || true',
            'npm audit --package-lock-only --omit=dev --json > audit-after.json || true',
        ]);
        const order = update().steps.map((s) => s.name ?? s.uses ?? '');
        const at = (name: string) => {
            expect(order).toContain(name);
            return order.indexOf(name);
        };
        expect(at('Production audit before')).toBeLessThan(at('Move the lagging entries'));
        expect(at('Move the lagging entries')).toBeLessThan(at('Refuse a version younger than the minimum release age'));
        expect(at('Refuse a version younger than the minimum release age'))
            .toBeLessThan(at('Hand the lockfile to the job that proposes it'));
        expect(at('Production audit after, and refuse a worse one'))
            .toBeLessThan(at('Hand the lockfile to the job that proposes it'));
    });
});

describe('what it is allowed to write, and as whom', () => {
    it('holds contents: write only in the job that pushes', () => {
        expect(wf.permissions).toEqual({ contents: 'read' });
        expect(propose().permissions).toEqual({ 'contents': 'write', 'pull-requests': 'write' });
        // The reporting job files an issue and reads the tree; it must not
        // gain the ability to push because the two live in one file.
        expect(wf.jobs.freshness.permissions).toEqual({ contents: 'read', issues: 'write' });
        expect(update().permissions).toEqual({ contents: 'read' });
        expect(Object.keys(wf.jobs)).toEqual(['freshness', 'update', 'propose']);
    });

    it('keeps the token away from everything that resolves packages', () => {
        // One direction is a write token beside npm, the other npm beside a
        // write token; either puts them back in one job.
        const secretsIn = (j: Job) => j.steps.filter((s) => /secrets\.|create-github-app-token/.test(JSON.stringify(s)));
        expect(secretsIn(update())).toEqual([]);
        expect(secretsIn(wf.jobs.freshness)).toEqual([]);
        // At a command position; the pull request's own text names npm too.
        const runsNpm = (s: Step) => /(?:^|[;&|(])\s*(?:npm|npx|node)\s/m.test(codeOf(s));
        expect(update().steps.filter(runsNpm).length).toBeGreaterThan(3);
        expect(propose().steps.filter(runsNpm).map((s) => s.name)).toEqual([]);
        expect(propose().steps.map((s) => s.uses).filter(Boolean)).toEqual([
            'actions/checkout@v7',
            'actions/download-artifact@v8',
            'actions/create-github-app-token@v3',
        ]);
        const checkouts = Object.values(wf.jobs)
            .flatMap((j) => j.steps)
            .filter((s) => (s.uses ?? '').startsWith('actions/checkout'));
        expect(checkouts).toHaveLength(3);
        expect(checkouts.map((s) => s.with)).toEqual(checkouts.map(() => ({ 'persist-credentials': false })));
    });

    it('mints the release App token, because a GITHUB_TOKEN pull request gets no checks', () => {
        const token = step(propose(), 'Mint release-bot token');
        expect(token.uses).toBe('actions/create-github-app-token@v3');
        expect(token.if).toBe("vars.RELEASE_APP_ID != ''");
        expect(token.with?.['app-id']).toBe('${{ vars.RELEASE_APP_ID }}');
        // Without the app the job still opens the PR and SAYS the checks will
        // be absent — a pull request somebody must nudge beats a weekly issue
        // nobody acts on, but only if the reason is stated.
        const warn = propose().steps.filter((s) => s.if === "vars.RELEASE_APP_ID == ''");
        expect(warn).toHaveLength(1);
        expect(warn[0].run).toContain('::warning');
    });

    it('pushes with that token when it has one, read from the step and not from the checkout', () => {
        const pr = step(propose(), 'Open or update the pull request');
        expect(pr.env?.GH_TOKEN).toBe('${{ steps.token.outputs.token || github.token }}');
        // Without this git has no credential at all, because the checkout
        // keeps none; it must come before the first fetch or push.
        const lines = codeOf(pr).split('\n').map((l) => l.trim());
        expect(lines).toContain('gh auth setup-git');
        expect(lines.indexOf('gh auth setup-git')).toBeLessThan(lines.findIndex((l) => /git (fetch|push)/.test(l)));
    });

    it('never force-pushes without a lease naming the sha it fetched', () => {
        const pr = step(propose(), 'Open or update the pull request');
        // The branch is regenerated weekly on a fresh main, so the push is a
        // replacement — but a lease with no expected value cannot refuse
        // somebody else's push, and this checkout tracks no remote branch.
        expect(pr.run).toContain('git fetch --no-tags origin "$BRANCH"');
        expect(pr.run).toContain('--force-with-lease="$BRANCH:$EXPECT"');
        expect(pr.run).toContain('EXPECT="$(git rev-parse FETCH_HEAD)"');
        // `--force` must never appear EXCEPT as `--force-with-lease`, and the
        // lookahead is what tells those two apart.
        expect(pr.run).not.toMatch(/git push[^\n]*(--force(?!-with-lease)|\s-f\b)/);
    });

    it('opens one pull request on one fixed branch, and updates it after that', () => {
        const pr = step(propose(), 'Open or update the pull request');
        expect(pr.run).toContain('BRANCH=deps/override-freshness');
        expect(pr.run).toContain('--method POST');
        expect(pr.run).toContain('--method PATCH');
        expect(pr.run).toContain('-f base=main');
    });
});

describe('it merges itself through the queue, and never around it', () => {
    const merge = () => step(propose(), 'Let it merge itself once the checks pass');

    it('enables auto-merge rather than merging', () => {
        // `--auto` hands the PR to the merge queue's own gate and waits for the
        // required checks. A bare `gh pr merge` would merge whatever is there.
        expect(codeOf(merge())).toMatch(/gh pr merge "\$N" --auto\b/);
    });

    it('NEVER bypasses the required checks', () => {
        // The one assertion in this file whose failure would be a security
        // problem rather than a tidiness one: with no approving review
        // required and no staging stage, the required checks are the only
        // thing between the weekly cron and production.
        const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
        const bypassing = steps
            .filter((s) => codeOf(s).includes('--admin'))
            .map((s) => s.name ?? s.uses ?? '(unnamed step)');
        expect(bypassing).toEqual([]);
        // Any merge at all must be the WAITING kind. Collected rather than
        // asserted inside the loop: a loop binding is an unresolvable subject
        // to the Class D ratchet, and the collection also names the offender.
        const mergesWithoutAuto = steps
            .flatMap((s) => codeOf(s).split('\n'))
            .map((l) => l.trim())
            .filter((l) => l.includes('gh pr merge') && !l.includes('--auto'));
        expect(mergesWithoutAuto).toEqual([]);
    });

    it('leaves the branch lifecycle to the job itself', () => {
        // `--delete-branch` has closed child PRs in this repo before, and the
        // branch is fetched-or-created by the push step every week, which is
        // one place rather than two.
        expect(codeOf(merge())).not.toContain('--delete-branch');
    });

    it('acts on the pull request the previous step named', () => {
        // The seam: the open-or-update step exports the number it actually
        // touched, so this step cannot act on a different pull request.
        expect(step(propose(), 'Open or update the pull request').run)
            .toContain('echo "PR_NUMBER=$N" >> "$GITHUB_ENV"');
        expect(codeOf(merge())).toContain('N="$PR_NUMBER"');
    });

    it('warns rather than fails when auto-merge cannot be enabled', () => {
        // The lockfile work is already pushed by then and the pull request is
        // correct, so a red job here would report the wrong thing.
        expect(codeOf(merge())).toContain('::warning');
    });

    it('does nothing twice', () => {
        // Re-running the weekly job (or a manual dispatch) must not try to
        // enable auto-merge on a PR that already has it — `gh pr merge --auto`
        // refuses, which would print the warning below as a FALSE alarm.
        //
        // Bound to the branch that decides, not to the word `autoMergeRequest`:
        // that word also appears in the success line, so a needle-level
        // assertion passed with the whole pre-check replaced by `already=""`.
        const code = codeOf(merge());
        expect(code).toMatch(/already="\$\(gh pr view "\$N" --json autoMergeRequest/);
        // Sliced at the branch rather than spanned across it: an interior
        // any-char span in a `toMatch` is what the Class C assertion-reach
        // ratchet counts, and it re-forms across a sibling block anyway.
        const whenAlready = code.split('if [ -n "$already" ]; then')[1] ?? '';
        expect(whenAlready).not.toBe('');
        expect(whenAlready.split('fi')[0]).toContain('exit 0');
    });
});

describe('the weekly report says where the work went', () => {
    it('points the lagging rows at the job instead of at a person', () => {
        // The issue is the only place a reader learns this is automated; a row
        // that keeps returning means the job did not run or could not push.
        const issue = stepRunning(wf.jobs.freshness, 'Dependency overrides are behind their own ranges');
        const body = scriptOf(issue);
        expect(issue.uses).toBe('actions/github-script@v9');
        expect(body).toContain('Move the lagging lockfile entries');
        expect(body).toContain('deps/override-freshness');
        // And the floor warning stays: raising it in package.json is still a
        // thing only a person does.
        expect(body).toContain('Raising the floor in `package.json` alone does NOT move the lockfile.');
    });
});

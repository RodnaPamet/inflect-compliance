#!/usr/bin/env node
/**
 * Which tests failed on main and in the merge queue, and how often.
 *
 *   npm run ci:test-failures                 # the last 14 days
 *   npm run ci:test-failures -- --days 30
 *   npm run ci:test-failures -- --json
 *
 * A test that fails now and then is noticed one red run at a time, and each
 * red run is opened by whoever meets it and then forgotten. This lists every
 * failed test of the window once, with how many runs it failed in, so the
 * same name coming back is visible.
 *
 * ─── Where the names come from ───────────────────────────────────────
 *
 * Jest's `github-actions` reporter (jest.config.js, on GitHub Actions only)
 * turns each failed test into an error annotation on its job, titled with the
 * test's full name, and each retried one into a warning titled `RETRY n: …`.
 * This reads those annotations from the check runs of the failed `CI` runs on
 * main (`push`) and in the merge queue (`merge_group`). A pull request's own
 * runs are left out: a branch's failures are usually the branch's own change.
 *
 * GitHub keeps at most ten error annotations per step, so a shard where more
 * than ten tests failed names ten of them. That many failures at once is a
 * broken change, not an unreliable test, and its run is read by hand anyway.
 *
 * A failed job with no test annotation is counted apart, by its name
 * (`jobsWithoutTestNames`): a build that ran out of memory, a job from before
 * the reporter existed, a step that failed before Jest started, the E2E suite
 * (Playwright, not Jest). It is never read as "no test failed". Only the jobs
 * that run Jest (the Test shards, `Ratchets`, `Flue`) are read for names:
 * another step's annotation names a step, not a test.
 *
 * ─── One failure, three red checks ───────────────────────────────────
 *
 * A failed shard turns its own job red and the `Test` roll-up, which is the
 * required check and reads every shard. The roll-up is not listed: the shard
 * is. (Until the shards uploaded their coverage after a failure as well,
 * `Coverage (≥60%)` went red with them for a missing shard: that is why one
 * failure used to show as three red checks.)
 *
 * Exit codes: 0 listed (whether or not anything failed), 4 the probe failed.
 * `--from-file <json>` reads a recorded `{ runs: [{ id, event, createdAt,
 * jobs: [{ id, name, annotations: [...] }] }] }` instead of asking GitHub,
 * which is how tests/unit/scripts/ci-test-failures.test.ts runs it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const days = Number(option('--days', '14'));
if (!Number.isInteger(days) || days < 1 || days > 90) {
    process.stderr.write('--days takes a whole number from 1 to 90\n');
    process.exit(4);
}

function repository() {
    if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const m = url.match(/github\.com[/:]([^/]+\/[^/.]+)(?:\.git)?$/);
    if (!m) throw new Error('cannot tell the repository from the origin remote');
    return m[1];
}

function gh(path) {
    const out = execFileSync('gh', ['api', path], {
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
}

/** Every page of a list endpoint; `--paginate` can stop after the first. */
function ghPages(path, key) {
    const rows = [];
    for (let page = 1; page <= 50; page++) {
        const sep = path.includes('?') ? '&' : '?';
        const body = gh(`${path}${sep}per_page=100&page=${page}`);
        const list = key ? body[key] : body;
        rows.push(...list);
        if (list.length < 100) return rows;
    }
    throw new Error(`more than 50 pages at ${path}`);
}

function collect() {
    const repo = repository();
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const runs = [];
    for (const event of ['push', 'merge_group']) {
        const branch = event === 'push' ? '&branch=main' : '';
        const found = ghPages(
            `repos/${repo}/actions/runs?event=${event}&status=failure&created=>=${since}${branch}`,
            'workflow_runs',
        ).filter((r) => r.name === 'CI');
        for (const run of found) {
            const jobs = ghPages(`repos/${repo}/actions/runs/${run.id}/jobs?filter=all`, 'jobs')
                .filter((j) => j.conclusion === 'failure')
                .map((j) => ({
                    id: j.id,
                    name: j.name,
                    annotations: ghPages(`repos/${repo}/check-runs/${j.id}/annotations`),
                }));
            runs.push({ id: run.id, event, createdAt: run.created_at, headSha: run.head_sha, jobs });
        }
    }
    return { repository: repo, since, runs };
}

/** `/home/runner/work/<repo>/<repo>/tests/x.test.ts` → `tests/x.test.ts`. */
function repoPath(path) {
    if (!path) return null;
    const m = path.match(/\/work\/[^/]+\/[^/]+\/(.+)$/);
    return m ? m[1] : path;
}

/** The jobs that run Jest, whose annotations are tests. Another step's annotation is not. */
function isJestJob(name) {
    return /^Test \(shard \d+\/\d+\)$/.test(name) || name === 'Ratchets' || name === 'Flue';
}

function isTestAnnotation(a) {
    return Boolean(a.title) && (a.annotation_level === 'failure' || /^RETRY \d+: /.test(a.title));
}

export function summarise(data) {
    const tests = new Map();
    const untitled = new Map();
    for (const run of data.runs) {
        for (const job of run.jobs) {
            const named = isJestJob(job.name) ? job.annotations.filter(isTestAnnotation) : [];
            // The `Test` roll-up fails because a shard did; the shard is counted.
            if (job.name === 'Test') continue;
            const jobName = job.name.replace(/ \(shard \d+\/\d+\)$/, '');
            if (named.length === 0) {
                const e = untitled.get(job.name) ?? { runs: new Set() };
                e.runs.add(run.id);
                untitled.set(job.name, e);
                continue;
            }
            for (const a of named) {
                const retried = /^RETRY \d+: /.test(a.title);
                const title = a.title.replace(/^RETRY \d+: /, '');
                const e = tests.get(title) ?? {
                    title,
                    files: new Set(),
                    failedRuns: new Set(),
                    retriedRuns: new Set(),
                    last: run.createdAt,
                    jobs: new Set(),
                };
                const file = repoPath(a.path);
                if (file && file !== '.github') e.files.add(file);
                (retried ? e.retriedRuns : e.failedRuns).add(run.id);
                e.jobs.add(jobName);
                if (run.createdAt > e.last) e.last = run.createdAt;
                tests.set(title, e);
            }
        }
    }
    const list = [...tests.values()]
        .map((e) => ({
            title: e.title,
            files: [...e.files].sort(),
            failedRuns: e.failedRuns.size,
            retriedRuns: e.retriedRuns.size,
            jobs: [...e.jobs].sort(),
            last: e.last,
        }))
        .sort((a, b) => b.failedRuns + b.retriedRuns - (a.failedRuns + a.retriedRuns)
            || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
    const jobsWithoutTestNames = [...untitled.entries()]
        .map(([name, e]) => ({ job: name, runs: e.runs.size }))
        .sort((a, b) => b.runs - a.runs || (a.job < b.job ? -1 : 1));
    return {
        since: data.since ?? null,
        failedRuns: data.runs.length,
        tests: list,
        jobsWithoutTestNames,
    };
}

function print(s) {
    const out = [];
    out.push(`Failed CI runs on main and in the merge queue${s.since ? ` since ${s.since}` : ''}: ${s.failedRuns}`);
    if (s.failedRuns === 0) {
        out.push('No run failed.');
        return out.join('\n');
    }
    out.push('');
    if (s.tests.length === 0) {
        out.push('No failed run named a test.');
    } else {
        out.push('Tests that failed, most often first (failed runs / runs where it passed on a retry):');
        for (const t of s.tests) {
            const again = t.failedRuns + t.retriedRuns > 1 ? '  AGAIN' : '';
            out.push(`  ${t.failedRuns} / ${t.retriedRuns}  ${t.title}${again}`);
            out.push(`         ${t.files.join(', ') || '(no file named)'}  last ${t.last}  in ${t.jobs.join(', ')}`);
        }
    }
    if (s.jobsWithoutTestNames.length > 0) {
        out.push('');
        out.push('Failed jobs that named no test (read their logs):');
        for (const j of s.jobsWithoutTestNames) out.push(`  ${j.runs}  ${j.job}`);
    }
    return out.join('\n');
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
    let data;
    try {
        const file = option('--from-file', null);
        data = file ? JSON.parse(readFileSync(file, 'utf8')) : collect();
    } catch (e) {
        // The probe failing is never a verdict: it says nothing about the tests.
        process.stderr.write(`could not read the runs: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}\n`);
        process.exit(4);
    }
    const s = summarise(data);
    process.stdout.write(`${flag('--json') ? JSON.stringify(s, null, 2) : print(s)}\n`);
}

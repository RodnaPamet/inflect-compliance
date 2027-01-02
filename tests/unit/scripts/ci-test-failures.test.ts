/**
 * `npm run ci:test-failures` lists the tests that failed on main and in the
 * merge queue, so a test that fails now and then shows up as one name with a
 * count. These cases run the script on recorded runs (`--from-file`), the way
 * it reads GitHub's annotations, and hold what it must never do: read a job
 * that named no test as "no test failed", count one failure twice, or give a
 * verdict when it could not read the runs.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.join(__dirname, '../../../scripts/ci-test-failures.mjs');

type Annotation = { title?: string; annotation_level: string; path?: string; message?: string };
type Job = { id: number; name: string; annotations: Annotation[] };
type Run = { id: number; event: string; createdAt: string; jobs: Job[] };

function failed(title: string, file: string): Annotation {
    return {
        title,
        annotation_level: 'failure',
        path: `/home/runner/work/inflect-compliance/inflect-compliance/${file}`,
        message: 'expect(received).toBe(expected)',
    };
}

const exitCode: Annotation = {
    annotation_level: 'failure',
    path: '.github',
    message: 'Process completed with exit code 1.',
};

function run(runs: Run[], ...extra: string[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-failures-'));
    const f = path.join(dir, 'runs.json');
    fs.writeFileSync(f, JSON.stringify({ since: '2026-12-18', runs }));
    const r = spawnSync(process.execPath, [SCRIPT, '--from-file', f, ...extra], { encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });
    return r;
}

const FLAKY = 'erp close review › a second reviewer signs';
const RUNS: Run[] = [
    {
        id: 1,
        event: 'merge_group',
        createdAt: '2026-12-20T10:00:00Z',
        jobs: [{ id: 11, name: 'Test (shard 3/12)', annotations: [failed(FLAKY, 'tests/integration/erp-close-review.test.ts'), exitCode] }],
    },
    {
        id: 2,
        event: 'push',
        createdAt: '2026-12-22T10:00:00Z',
        jobs: [
            { id: 21, name: 'Test (shard 5/12)', annotations: [failed(FLAKY, 'tests/integration/erp-close-review.test.ts'), exitCode] },
            // The same failure inside one run is one failed run, not two.
            { id: 22, name: 'Test (shard 5/12)', annotations: [failed(FLAKY, 'tests/integration/erp-close-review.test.ts')] },
            { id: 23, name: 'Build', annotations: [exitCode] },
            // The roll-up fails because the shard did: not counted again.
            { id: 24, name: 'Test', annotations: [exitCode] },
            // Another step's titled annotation names the step, not a test.
            { id: 25, name: 'Security', annotations: [{ title: 'SAST gate', annotation_level: 'failure', path: '.github' }] },
        ],
    },
    {
        id: 3,
        event: 'push',
        createdAt: '2026-12-23T10:00:00Z',
        jobs: [{ id: 31, name: 'Test (shard 1/12)', annotations: [failed('once only', 'tests/unit/a.test.ts')] }],
    },
];

describe('ci:test-failures', () => {
    it('counts each test once per failed run and names its file without the runner prefix', () => {
        const r = run(RUNS, '--json');
        expect(r.status).toBe(0);
        const s = JSON.parse(r.stdout);
        expect(s.failedRuns).toBe(3);
        expect(s.tests[0]).toEqual({
            title: FLAKY,
            files: ['tests/integration/erp-close-review.test.ts'],
            failedRuns: 2,
            retriedRuns: 0,
            jobs: ['Test'],
            last: '2026-12-22T10:00:00Z',
        });
        expect(s.tests[1].title).toBe('once only');
    });

    it('lists a failed job that named no test apart, never as no failure', () => {
        const s = JSON.parse(run(RUNS, '--json').stdout);
        expect(s.jobsWithoutTestNames).toEqual([
            { job: 'Build', runs: 1 },
            { job: 'Security', runs: 1 },
        ]);
        expect(s.tests.map((t: { title: string }) => t.title)).not.toContain('SAST gate');
    });

    it('marks a test that failed in more than one run', () => {
        const r = run(RUNS);
        expect(r.status).toBe(0);
        const again = r.stdout.split('\n').filter((l) => l.includes('AGAIN'));
        expect(again).toHaveLength(1);
        expect(again[0]).toContain(FLAKY);
    });

    it('counts a retry apart from a failure', () => {
        const s = JSON.parse(
            run(
                [
                    {
                        id: 9,
                        event: 'push',
                        createdAt: '2026-12-24T10:00:00Z',
                        jobs: [
                            {
                                id: 91,
                                name: 'Test (shard 2/12)',
                                annotations: [{ title: `RETRY 1: ${FLAKY}`, annotation_level: 'warning' }],
                            },
                        ],
                    },
                ],
                '--json',
            ).stdout,
        );
        expect(s.tests).toEqual([expect.objectContaining({ title: FLAKY, failedRuns: 0, retriedRuns: 1 })]);
    });

    it('says no run failed when none did', () => {
        const r = run([]);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain('No run failed.');
    });

    it('gives no verdict when it cannot read the runs', () => {
        const r = spawnSync(process.execPath, [SCRIPT, '--from-file', '/nonexistent/runs.json'], { encoding: 'utf8' });
        expect(r.status).toBe(4);
        expect(r.stdout).toBe('');
    });

    it('refuses a window it would not read', () => {
        const r = spawnSync(process.execPath, [SCRIPT, '--days', '0'], { encoding: 'utf8' });
        expect(r.status).toBe(4);
    });
});

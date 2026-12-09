/**
 * The required-checks tool refuses the states that produced false greens.
 *
 * ─── Why this guard, and why behavioural ────────────────────────────
 *
 * `scripts/pr-required-checks.mjs` exists because hand-written watchers in this
 * repository have reported GREEN on pull requests with ZERO required checks,
 * repeatedly, always via `pending == 0 && failures == 0` — both halves of which
 * are trivially true of an empty set.
 *
 * A repair to a detector is worth exactly what its demonstration on the input
 * that defeated it is worth. So these cases are the REAL states, taken from the
 * runs that were misread:
 *
 *   - #6202 at 16:14:02Z — 6 contexts reported, ALL SEVEN required absent, a
 *     watcher said "4 pass, 0 fail, 0 pending" and I believed it;
 *   - the empty rollup in the seconds after a push or a cancel;
 *   - the seven `Test (shard N/7)` rows passing while the `Test` ROLLUP, which
 *     is the thing that actually gates, has not reported.
 *
 * The script is RUN rather than imported: the exit code is the contract every
 * caller reads, so the exit code is what is asserted.
 *
 * ─── Why the file is not called `pr-required-checks` ────────────────
 *
 * It guards `scripts/pr-required-checks.mjs`, so matching the script's name
 * would be the obvious choice — and `tests/guards/no-epic-named-ratchets.test.ts`
 * refuses it: `/^pr-/` is how that guard catches a ratchet named after a single
 * pull request (`pr-b-…`, `pr-1-…`), and it cannot tell a concept from a PR
 * number. The convention it enforces is to name a guard for the INVARIANT it
 * protects, which is what this name does. Do not "fix" it back.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.join(process.cwd(), 'scripts/pr-required-checks.mjs');
const SEVEN = 'Build,Change class,Lint,Ratchets,Security,Test,Typecheck';

/** Exit codes the script documents. Duplicated here on purpose: a test that
 *  imported them would pass if both moved together. */
const GREEN = 0;
const RED = 1;
const PENDING = 2;
const INCOMPLETE = 3;
const UNKNOWN = 4;

type Ctx = { __typename?: string; name?: string; status?: string; conclusion?: string | null };

const check = (contexts: Ctx[], required = SEVEN): { code: number; out: string } => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prchecks-'));
    try {
        const f = path.join(dir, 'rollup.json');
        fs.writeFileSync(f, JSON.stringify(contexts.map((c) => ({ __typename: 'CheckRun', ...c }))));
        const r = spawnSync(process.execPath, [SCRIPT, '--rollup-file', f, '--required', required], {
            encoding: 'utf8',
        });
        return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

const passing = (names: readonly string[]): Ctx[] =>
    names.map((name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' }));

describe('the states that produced false greens', () => {
    it('an EMPTY rollup is INCOMPLETE, never green', () => {
        // `pending == 0 && failures == 0` is true here. That is the whole bug.
        const r = check([]);
        expect(r.code).toBe(INCOMPLETE);
        expect(r.out).toContain('7 absent');
    });

    it('the real #6202 state — 6 contexts, all seven required absent — is INCOMPLETE', () => {
        const r = check(passing([
            'Commit identities', 'Branch freshness (behind-base nudge)', 'Detect changes', 'Build docs site',
        ]).concat([
            { name: 'Collector image', status: 'COMPLETED', conclusion: 'SKIPPED' },
            { name: 'Postgres image', status: 'COMPLETED', conclusion: 'SKIPPED' },
        ]));
        expect(r.code).toBe(INCOMPLETE);
        // The verdict must NAME what is missing, or a reader learns nothing.
        expect(r.out).toContain('Typecheck');
        expect(r.out).toContain('ABSENT');
    });

    it('the Test SHARDS passing do not satisfy the Test ROLLUP', () => {
        // Matching on a prefix counts seven shards and misses the thing that
        // gates. The rollup is a separate context with the exact name `Test`.
        const shards = Array.from({ length: 7 }, (_, i) => `Test (shard ${i + 1}/7)`);
        const r = check(passing(['Build', 'Change class', 'Lint', 'Ratchets', 'Security', 'Typecheck', ...shards]));
        expect(r.code).toBe(INCOMPLETE);
        expect(r.out).toContain('1 absent (Test)');
    });
});

describe('the verdicts it does give', () => {
    it('GREEN only when every required context is present and successful', () => {
        const r = check(passing(SEVEN.split(',')));
        expect(r.code).toBe(GREEN);
        expect(r.out).toContain('all 7 required contexts passed');
    });

    it('PENDING when all are present and one is still running', () => {
        const ctx = passing(SEVEN.split(','));
        ctx[3] = { name: 'Ratchets', status: 'IN_PROGRESS', conclusion: null };
        const r = check(ctx);
        expect(r.code).toBe(PENDING);
        expect(r.out).toContain('1 still running');
    });

    it('RED on a failure, and a failure OUTRANKS an absence', () => {
        // A red context is news whatever else is missing; reporting INCOMPLETE
        // would bury it behind "not yet".
        const r = check([{ name: 'Lint', status: 'COMPLETED', conclusion: 'FAILURE' }]);
        expect(r.code).toBe(RED);
        expect(r.out).toContain('Lint failed');
    });

    it('counts a CANCELLED or TIMED_OUT required context as RED', () => {
        for (const conclusion of ['CANCELLED', 'TIMED_OUT']) {
            const ctx = passing(SEVEN.split(','));
            ctx[0] = { name: 'Build', status: 'COMPLETED', conclusion };
            expect({ conclusion, code: check(ctx).code }).toEqual({ conclusion, code: RED });
        }
    });

    it('refuses to call a SKIPPED required context green', () => {
        // A skip has two causes — a path filter, or a cascade from a failed
        // upstream — and this tool cannot tell them apart, so it does not guess.
        const ctx = passing(SEVEN.split(','));
        ctx[6] = { name: 'Typecheck', status: 'COMPLETED', conclusion: 'SKIPPED' };
        const r = check(ctx);
        expect(r.code).not.toBe(GREEN);
        expect(r.code).toBe(INCOMPLETE);
    });

    it('UNKNOWN when the required set cannot be read, never GREEN', () => {
        // An empty required list would make every other predicate vacuous, so
        // it is the one case that must not produce a verdict about the PR.
        const r = check(passing(SEVEN.split(',')), ' ');
        expect(r.code).toBe(UNKNOWN);
    });

    it('UNKNOWN when the probe itself fails', () => {
        const r = spawnSync(process.execPath, [SCRIPT, '--rollup-file', '/nonexistent/rollup.json', '--required', SEVEN], { encoding: 'utf8' });
        expect(r.status).toBe(UNKNOWN);
        expect(`${r.stdout}${r.stderr}`).toContain('could not verify');
    });
});

describe('the report carries its own identity', () => {
    it('prints the denominator beside the verdict', () => {
        // "0 failing" and "0 of 7 present" are indistinguishable without it.
        const r = check(passing(SEVEN.split(',')));
        expect(r.out).toContain('required=7');
        expect(r.out).toContain('contexts seen=7');
    });

    it('emits machine-readable output carrying the exit code it returned', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prchecks-'));
        try {
            const f = path.join(dir, 'r.json');
            fs.writeFileSync(f, JSON.stringify([]));
            const r = spawnSync(process.execPath, [SCRIPT, '--rollup-file', f, '--required', SEVEN, '--json'], { encoding: 'utf8' });
            const parsed = JSON.parse(r.stdout) as { verdict: string; exitCode: number; rows: unknown[] };
            expect(parsed.verdict).toBe('INCOMPLETE');
            expect(parsed.exitCode).toBe(r.status);
            expect(parsed.rows).toHaveLength(7);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('the required set is read from the repository, not written down', () => {
    it('names no required context as a literal in the script', () => {
        // A literal list drifts from branch protection silently, and in the one
        // direction that matters: a context added there and not here would be
        // missing from every verdict this tool ever gives.
        const src = fs.readFileSync(SCRIPT, 'utf8');
        const code = src
            .split('\n')
            .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/*'))
            .join('\n');
        const literals = ['Typecheck', 'Ratchets', 'Change class'].filter((n) => code.includes(`'${n}'`));
        expect(literals).toEqual([]);
        expect(code).toContain('required_status_checks');
    });
});

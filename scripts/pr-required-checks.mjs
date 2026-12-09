#!/usr/bin/env node
/**
 * Is a pull request's REQUIRED check set present and green? Answered by name.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS IS A TOOL AND NOT A REMEMBERED RULE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * "Green" has been got wrong by hand-written watchers in this repository more
 * often than any other single thing, always in the same direction and always
 * towards a FALSE GREEN. The shape is:
 *
 *     pending == 0  &&  failures == 0     ->  "green"
 *
 * Both halves are trivially true of an EMPTY set. In the window right after a
 * push, a cancel, a force-push or a `gh pr update-branch`, the superseded run's
 * checks are gone and the replacement has not registered its own — and a QUEUED
 * workflow run contributes zero check runs at all. Measured on #6202,
 * 2026-12-09: a watcher reported `4 pass, 0 fail, 0 pending` on a pull request
 * where ALL SEVEN required contexts were absent. The same hole was written three
 * separate times in one session by somebody who had the lesson in front of them.
 *
 * So the verdict here is POSITIVE and BY NAME: every required context must be
 * PRESENT, COMPLETED and SUCCESS. A count of what is outstanding can never
 * express "nothing has started", which is the state that matters.
 *
 *     node scripts/pr-required-checks.mjs 6202
 *     node scripts/pr-required-checks.mjs 6202 --json
 *
 * As a wait loop, where only 2 and 3 mean keep going:
 *
 *     until node scripts/pr-required-checks.mjs 6202; do
 *         rc=$?; [ "$rc" = 2 ] || [ "$rc" = 3 ] || break; sleep 60
 *     done
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE EXIT CODES DISTINGUISH FIVE STATES, NOT TWO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   0  GREEN       every required context present and successful
 *   1  RED         a required context failed, was cancelled or timed out
 *   2  PENDING     every required context exists; some are still running
 *   3  INCOMPLETE  a required context does not exist yet — NOT a pass, and the
 *                  state the false greens above were actually in
 *   4  UNKNOWN     the probe failed, or the required set could not be read.
 *                  "I cannot tell" is a different answer from "nothing is
 *                  wrong", and it must never borrow the other's exit code.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE REQUIRED SET IS READ FROM THE REPOSITORY, NEVER WRITTEN DOWN HERE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * It comes from the active rulesets' `required_status_checks`, which is the
 * same thing branch protection evaluates. A literal list in this file would
 * drift from the ruleset silently, and the drift would be invisible in exactly
 * the direction that matters: a context added to branch protection and not here
 * would be missing from every verdict this tool ever gives. Reading it also
 * means `Test` arrives as the ROLLUP name it is, so matching is exact and the
 * seven `Test (shard N/7)` rows are never mistaken for the thing that gates.
 *
 * `--required "A,B"` and `--rollup-file <path>` replace the two reads for
 * offline use; they are how `tests/guards/required-checks-verdict.test.ts` exercises
 * the verdict against the states that produced the false greens. Neither can
 * widen anything: this tool makes no writes of any kind.
 *
 * @module scripts/pr-required-checks
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

export const VERDICT = {
    GREEN: 0,
    RED: 1,
    PENDING: 2,
    INCOMPLETE: 3,
    UNKNOWN: 4,
};

/** Conclusions that mean a context decided against the change. */
const FAILING = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);
/** Conclusions that mean a context decided for it. `SKIPPED` is NOT one. */
const PASSING = new Set(['SUCCESS']);

/**
 * The verdict. PURE — this is the part that was wrong three times, so it is the
 * part that has to be testable without a network.
 *
 * `contexts` is normalised to `{ name, status, conclusion }`. A required
 * context that is SKIPPED counts as neither pass nor failure: a skip has two
 * causes (a path filter, or a cascade from a failed upstream) and this tool
 * cannot tell them apart, so it reports INCOMPLETE rather than guessing. That
 * is the conservative direction — it refuses to call something green.
 */
export function verdictOf(required, contexts) {
    if (required.length === 0) {
        return { code: VERDICT.UNKNOWN, reason: 'no required contexts could be read', rows: [] };
    }
    const byName = new Map();
    for (const c of contexts) if (c && typeof c.name === 'string') byName.set(c.name, c);

    const rows = required.map((name) => {
        const c = byName.get(name);
        if (c === undefined) return { name, state: 'ABSENT' };
        if (c.status !== 'COMPLETED') return { name, state: c.status === undefined ? 'ABSENT' : 'RUNNING' };
        if (PASSING.has(c.conclusion)) return { name, state: 'PASS' };
        if (FAILING.has(c.conclusion)) return { name, state: `FAIL:${c.conclusion}` };
        return { name, state: `UNDECIDED:${c.conclusion ?? 'none'}` };
    });

    // ORDER MATTERS: a real failure outranks an absence, because a red context
    // is news whatever else is missing. Everything else is "not yet".
    const failed = rows.filter((r) => r.state.startsWith('FAIL:'));
    if (failed.length > 0) {
        return { code: VERDICT.RED, reason: `${failed.map((r) => r.name).join(', ')} failed`, rows };
    }
    const absent = rows.filter((r) => r.state === 'ABSENT');
    const undecided = rows.filter((r) => r.state.startsWith('UNDECIDED:'));
    if (absent.length > 0 || undecided.length > 0) {
        const why = [
            absent.length > 0 ? `${absent.length} absent (${absent.map((r) => r.name).join(', ')})` : null,
            undecided.length > 0 ? `${undecided.length} neither pass nor fail` : null,
        ].filter(Boolean).join('; ');
        return { code: VERDICT.INCOMPLETE, reason: why, rows };
    }
    const running = rows.filter((r) => r.state === 'RUNNING');
    if (running.length > 0) {
        return { code: VERDICT.PENDING, reason: `${running.length} still running`, rows };
    }
    return { code: VERDICT.GREEN, reason: `all ${rows.length} required contexts passed`, rows };
}

/**
 * `gh`, with its OWN explanation kept.
 *
 * `execFileSync` builds a message that begins "Command failed: " and the whole
 * command line, which for the GraphQL read is a multi-line query that buries
 * the one useful sentence — gh's stderr, e.g. "Could not resolve to a
 * PullRequest with the number of 999999". The diagnostic path is the one that
 * matters most when something is wrong, so it keeps the explanation and drops
 * the echo.
 */
const gh = (args) => {
    try {
        return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
        const said = String(err?.stderr ?? '').trim().split('\n').filter(Boolean);
        const why = said.length > 0 ? said[said.length - 1] : (err?.message ?? 'gh failed');
        throw new Error(`gh ${args[0]}${args[1] ? ' ' + args[1] : ''}: ${why}`);
    }
};

/** The required contexts every ACTIVE ruleset asks for, unioned. */
function readRequiredContexts(repo) {
    const list = JSON.parse(gh(['api', `repos/${repo}/rulesets`]));
    const names = new Set();
    for (const rs of list) {
        if (rs.enforcement !== 'active') continue;
        const detail = JSON.parse(gh(['api', `repos/${repo}/rulesets/${rs.id}`]));
        for (const rule of detail.rules ?? []) {
            if (rule.type !== 'required_status_checks') continue;
            for (const c of rule.parameters?.required_status_checks ?? []) {
                if (typeof c.context === 'string') names.add(c.context);
            }
        }
    }
    return [...names].sort();
}

const ROLLUP_QUERY = `query($o:String!,$r:String!,$n:Int!){
  repository(owner:$o,name:$r){ pullRequest(number:$n){
    state headRefOid
    commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100){ nodes{
      __typename
      ... on CheckRun { name status conclusion }
      ... on StatusContext { context state }
    } } } } } }
  } }
}`;

/** Normalise CheckRun and StatusContext into one shape. */
export function normaliseContexts(nodes) {
    return (nodes ?? []).map((n) => {
        if (n.__typename === 'StatusContext') {
            const done = n.state !== 'PENDING' && n.state !== 'EXPECTED';
            return { name: n.context, status: done ? 'COMPLETED' : 'IN_PROGRESS', conclusion: done ? n.state : null };
        }
        return { name: n.name, status: n.status, conclusion: n.conclusion };
    });
}

function readRollup(repo, number) {
    const [owner, name] = repo.split('/');
    const out = JSON.parse(gh([
        'api', 'graphql', '-f', `query=${ROLLUP_QUERY}`,
        '-F', `o=${owner}`, '-F', `r=${name}`, '-F', `n=${number}`,
    ]));
    const pr = out?.data?.repository?.pullRequest;
    if (!pr) throw new Error(`pull request ${number} not found in ${repo}`);
    const commit = pr.commits?.nodes?.[0]?.commit;
    return {
        state: pr.state,
        headRefOid: pr.headRefOid,
        contexts: normaliseContexts(commit?.statusCheckRollup?.contexts?.nodes),
    };
}

/**
 * Why nothing has registered yet, when it has not — the usual cause of
 * INCOMPLETE, and the actionable half of the report. A queued run has created
 * no check runs, and on this repository the concurrency group holds ONE pending
 * run, so a second push sits behind the first rather than replacing it.
 */
function runHint(repo, sha) {
    try {
        const runs = JSON.parse(gh([
            'run', 'list', '--repo', repo, '--commit', sha, '--limit', '10',
            '--json', 'name,status,conclusion',
        ]));
        const ci = runs.find((r) => r.name === 'CI');
        if (!ci) return 'no CI workflow run exists for this commit yet';
        if (ci.status !== 'completed') return `the CI run is ${ci.status} — a queued run creates no checks`;
        return `the CI run is completed/${ci.conclusion}`;
    } catch {
        return null;
    }
}

const NAME_OF = Object.fromEntries(Object.entries(VERDICT).map(([k, v]) => [v, k]));

function main(argv) {
    const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
    const asJson = argv.includes('--json');
    const requiredArg = flag('required');
    const rollupFile = flag('rollup-file');
    const number = argv.find((a) => /^\d+$/.test(a));

    let required;
    let rollup;
    let repo = flag('repo');
    try {
        if (rollupFile !== undefined) {
            const raw = JSON.parse(fs.readFileSync(rollupFile, 'utf8'));
            rollup = Array.isArray(raw)
                ? { state: 'OPEN', headRefOid: 'offline', contexts: normaliseContexts(raw) }
                : { state: raw.state ?? 'OPEN', headRefOid: raw.headRefOid ?? 'offline', contexts: normaliseContexts(raw.contexts) };
        }
        if (requiredArg !== undefined) {
            required = requiredArg.split(',').map((s) => s.trim()).filter(Boolean);
        }
        if (required === undefined || rollup === undefined) {
            repo = repo ?? JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
            required = required ?? readRequiredContexts(repo);
            if (rollup === undefined) {
                if (number === undefined) throw new Error('usage: pr-required-checks.mjs <pr-number> [--json]');
                rollup = readRollup(repo, number);
            }
        }
    } catch (err) {
        // A failed probe is UNKNOWN, never a verdict. `|| echo 0` is the shape
        // this branch exists to refuse.
        const msg = err instanceof Error ? err.message : String(err);
        if (asJson) console.log(JSON.stringify({ verdict: 'UNKNOWN', reason: msg }, null, 2));
        else console.error(`UNKNOWN — could not verify: ${msg}`);
        return VERDICT.UNKNOWN;
    }

    const v = verdictOf(required, rollup.contexts);
    const hint = v.code === VERDICT.INCOMPLETE && repo !== undefined && rollup.headRefOid !== 'offline'
        ? runHint(repo, rollup.headRefOid)
        : null;

    if (asJson) {
        console.log(JSON.stringify({
            verdict: NAME_OF[v.code], exitCode: v.code, reason: v.reason,
            pr: number ?? null, headRefOid: rollup.headRefOid,
            required, rows: v.rows, contextsSeen: rollup.contexts.length,
            hint,
        }, null, 2));
        return v.code;
    }

    // The identity and the denominator go BESIDE the verdict: "0 failing" and
    // "0 of 7 present" are indistinguishable without them.
    console.log(`${NAME_OF[v.code]} — ${v.reason}`);
    console.log(`  pr=${number ?? '-'} head=${rollup.headRefOid} required=${required.length} contexts seen=${rollup.contexts.length}`);
    for (const r of v.rows) console.log(`  ${r.state.padEnd(12)} ${r.name}`);
    if (hint) console.log(`  why: ${hint}`);
    return v.code;
}

if (process.argv[1] && process.argv[1].endsWith('pr-required-checks.mjs')) {
    process.exit(main(process.argv.slice(2)));
}

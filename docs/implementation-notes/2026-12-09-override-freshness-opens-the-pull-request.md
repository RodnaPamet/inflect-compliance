# 2026-12-09 — the dependency-drift report opens its own pull request

**Commit:** `(this PR)` ci(deps): override freshness opens the lockfile pull request

Closes #6176.

## Design

`.github/workflows/override-freshness.yml` has run weekly since #2545: it
compares every version-forcing `overrides` entry against the live npm registry
and the GitHub Advisory Database, and maintains one tracking issue. The issue
it files has been accurate and the work it describes has been done by hand
three times in a fortnight — #5861, #6061, #6176 — and the command was the
same every time:

```
npm update <names> && git commit package-lock.json
```

That is because exactly one of the classes the checker reports is mechanical.
`lagging` means the lockfile sits below a version the override's **own range
already admits** (the hono shape), so moving it raises no floor, decides
nothing about any advisory, and has one correct answer. Every other class is a
judgement: a `floor` finding asks whether a fix moved past a pinned major and
carries a `FLOOR-STALE-UNTIL` deferral mechanism for exactly that reason, an
`empty-range` override is inert, and an `advisory` finding is a claim about a
security fact.

So the split is the design: a second job, `update`, moves the lagging class and
opens a pull request; the tracking issue keeps everything a person has to
decide, and now points at the job so a row that keeps returning reads as "the
job could not push" rather than "nobody has got round to it".

```
  freshness (weekly, non-blocking)
    │  self-test the comparators          (blocking: a broken comparator
    │                                      reports a clean bill forever)
    │  check-override-freshness --json
    │  outputs: lagging  wrong  inert  names
    │                                 └── the lagging packages BY NAME
    ├── open or update the tracking issue  (floor / advisory / inert)
    │
    └── update   if: lagging != '0' && names != ''
          mint the release App token        (else: annotate "no checks")
          setup-node-prisma                 ← the lockfile as committed,
                                              through the shared action's
                                              RETRIED `npm ci`
          npm audit --omit=dev              ← before
          npm update $NAMES
          re-check ──── 0 lagging AND 0 registry skips, else REFUSE
          npm audit --omit=dev ──── not worse at any severity, else REFUSE
          git diff --name-only ──── exactly package-lock.json, else REFUSE
          push deps/override-freshness, open or update the PR
```

### Why each refusal is there

**A re-check that cannot vouch for its own registry read.** A run whose
registry lookups were rate-limited reports every package clean, and that is
indistinguishable from "nothing is behind" — the precise failure this whole
workflow exists to prevent. A `skip` finding whose note is a registry failure
is therefore a refusal, not a pass. An **advisory** lookup that was throttled
is deliberately not refused: it decides the floor and advisory classes, which
this job does not touch, and refusing them would stop a lockfile move over
metadata the job never reads. Both halves of that scope are pinned, so
widening the gate to every skip — or narrowing it to none, which would make it
a gate that cannot fail — is a visible decision.

**A production audit that got worse.** Compared per severity rather than on a
total, so a bump that trades a moderate away for a high cannot pass by keeping
the level. `--omit=dev`, because a dev-only advisory is not a reason to refuse.

**Any file but the lockfile.** Tested by equality, not by "does the diff
contain the lockfile": `npm update` also writing `package.json` is a floor
move, which is a security decision, and the job fails rather than pushing one.

The install goes through `.github/actions/setup-node-prisma` rather than a
bare `npm ci`, because `tests/guards/ci-flake-hardening.test.ts` refuses one
anywhere under `.github/`: a transient registry ECONNRESET failed an otherwise
green Build job in 2026-06, and the retry is deliberately kept in one place.
That action also generates the Prisma client, which this job has no use for —
it writes only into `node_modules`, so it cannot reach the lockfile-only diff.
Writing the retry loop inline instead would have satisfied the guard and put a
second copy of it in the repo, which is what the action exists to prevent.

### Identity

The pull request is opened with the release App's token when `RELEASE_APP_ID`
is configured, for the reason `release.yml:120` already records: *"pushes made
with GITHUB_TOKEN never trigger workflows, whereas an App token does."* A pull
request opened with the default token arrives with every required check ABSENT
and can never merge. Without the app the job still opens it and annotates the
run to say so — a pull request somebody must nudge beats a weekly issue nobody
acts on, but only if the reason is stated.

## Files

| File | Role |
|---|---|
| `.github/workflows/override-freshness.yml` | the `names` output, the `update` job, and the issue prose now pointing at it |
| `tests/guards/override-freshness-automation.test.ts` | parses the workflow and **executes** both refusals against fixtures |
| `tests/guardrails/ci-checks-unreachable-before-merge.json` | registers `override-freshness.yml:update` as never PR-reachable, with what covers it |
| `tests/guardrails/contended-json-format.test.ts` | the `keyOrderSha` pin for that one-entry insert |
| `docs/dependency-policy.md` | the lagging class is automated; every other class is a decision |

## Decisions

- **Only the `lagging` class.** The alternative — one job that acts on
  everything the checker reports — would be raising floors in `package.json` on
  a schedule, which is a security decision made by a cron entry. The scope is
  held by a guard rather than by the job's own comment, because the filter is
  one word away from `||  x.level === 'floor'`.

- **The guard EXECUTES the refusals rather than reading them.** Written first
  as text assertions, it passed with the whole `if (skipped.length) { … }` body
  emptied to `if (false)`: the filter was still spelled out in the file, it
  just decided nothing. Extracting each `node -e` body and running it over
  fixtures turns "the script mentions a filter" into "a registry skip exits 1",
  and that version fails for all six mutations tried, including the one the
  text version missed.

- **`--force-with-lease` with an explicit expected sha, never a bare force.**
  The branch is regenerated weekly on a fresh `main`, which is what keeps the
  pull request from going stale — so the push is a replacement. But a lease
  with no expected value cannot refuse anybody: this checkout tracks no remote
  branch, so git would reject it as stale info, and the obvious "fix" is
  `--force`. The job fetches the branch, names the sha it fetched in the lease,
  and creates the branch with no force at all when it does not exist yet.

- **An empty `npm update` is a no-op, not a failure.** A finding that was real
  when the issue was written and is not real now (a peer updated the lockfile
  first) leaves the diff empty; the job annotates it and opens nothing. The
  gate needs both `lagging != '0'` **and** `names != ''`, because a count with
  no names would run `npm update` with no package list — which updates the
  whole tree.

- **Non-blocking, as the reporting half already was.** The `update` job is
  registered in `ci-checks-unreachable-before-merge.json` as `never`
  PR-reachable: it runs on a schedule, after a registry read, and no
  pull-request event can satisfy its condition. What a pull request *can* check
  is the scope and the refusals, which is what the new guard does.

- **It auto-merges, by owner instruction (2026-12-09), and that is the
  consequential part.** `main protection` has `required_status_checks` and
  `merge_queue` but no `pull_request` rule, so there is no approving review;
  and a merge reaches production with no further approval and no staging
  stage. So the required checks are the only thing between the cron and
  production — which is what makes the three refusals above load-bearing
  rather than belt-and-braces, and why the guard fails on `--admin` in any
  executable line. `--auto` hands the pull request to the queue's gate and
  waits; the queue RE-RUNS the seven contexts on its own candidate, so a bump
  that is green alone and red against a moved main is caught there rather
  than on main. With no release App token the required contexts never report,
  the queue refuses the candidate, and auto-merge waits — the degradation is
  "nothing happens", not "it merges unchecked".

- **Verified against the real tree before shipping.** Six packages were
  lagging on `main` when this was written — `@modelcontextprotocol/client`,
  `hono`, `@typescript-eslint/parser`, `typescript-eslint`, `glob`,
  `minimatch`. Running the job's own sequence locally cleared all six, touched
  `package-lock.json` and nothing else, and left the production audit at zero
  across every severity. The lockfile was restored afterwards; this pull
  request moves no dependency.

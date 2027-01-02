# 2027-01-01 — Counting the tests that fail on main

## Design

A test that fails now and then on main or in the merge queue was noticed one
red run at a time: whoever met the red run opened it, re-ran it and moved on,
and the next person did the same. Nothing added the runs up, so the same name
coming back was invisible.

Two changes make it visible:

1. On GitHub Actions, Jest also runs its `github-actions` reporter
   (`jest.config.js`, `silent: true`). Each failed test becomes an error
   annotation on its job, titled with the test's full name and pointing at its
   file.
2. `npm run ci:test-failures` (`scripts/ci-test-failures.mjs`) reads the failed
   `CI` runs of the last N days on main (`push`) and in the merge queue
   (`merge_group`), takes the annotations of the jobs that run Jest (the Test
   shards, `Ratchets`, `Flue`), and lists each test once with the number of
   runs it failed in. A test that failed in more than one run is marked.

A third change is about reading the checks: every shard, and `Ratchets` and
`Flue`, now upload their coverage file also when a test failed
(`if: ${{ !cancelled() }}`). Before, a failed test left its shard without the
artifact, and `Coverage (≥60%)` then failed for a missing shard, so one failed
test showed as three red checks: the shard, the `Test` roll-up and Coverage.
Of the 29 failed runs on main and in the queue in the week before, 20 had
exactly those three.

## Files

| File | Role |
| --- | --- |
| `jest.config.js` | adds the `github-actions` reporter on GitHub Actions only |
| `scripts/ci-test-failures.mjs` | lists failed tests across recent runs |
| `package.json` | `ci:test-failures` |
| `.github/workflows/ci.yml` | coverage uploads also after a failed test |
| `tests/unit/scripts/ci-test-failures.test.ts` | runs the script on recorded runs |

## Decisions

- **Read annotations, not logs.** The logs of a sharded run are large and their
  format belongs to Jest's default reporter. An annotation is a structured
  record GitHub keeps per job, with the title and the file apart.
- **Only Jest jobs are read for names.** Another step's titled annotation (the
  SAST gate's, for example) names a step, not a test. A failed job with no test
  annotation is listed apart by its name, never read as "no test failed": a
  crash, an out-of-memory build, the E2E suite.
- **The roll-up is not counted.** `Test` fails because a shard did, and the
  shard is already counted.
- **Pull request runs are left out.** A branch's failures are usually its own
  change; main and the queue are where a reliable test should never fail.
- **A crashed shard still fails Coverage.** It writes no file; the upload then
  uploads nothing, and the gate fails for the missing shard as before. Only a
  shard that finished with a failed test now uploads.
- **Runs from before the reporter name no test.** They are listed under the
  jobs that named none, so the first weeks read as unattributed, not clean.

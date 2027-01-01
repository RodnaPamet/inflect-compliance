# 2027-01-01 — The push to main skips what the merge queue already tested

## Design

A change used to run the full test suite three times: on the pull request, on
the merge-queue candidate, and on the push to `main`. The queue fast-forwards
`main` to the commit its candidate run tested, so the third run tests the same
tree a second time and can only repeat the queue's answer.

`ci.yml` now has a push-only job, `queue-tested` ("Tested in the merge queue").
It lists this workflow's `merge_group` runs for the pushed commit and answers
`tested=true` only when one of them has every job of a fixed list successful,
by name: `Lint`, `Typecheck`, `Test`, `Ratchets`, `Flue runtime` and
`Coverage (≥60%)`. The queue merges once its required checks pass, so its run
may still be finishing the coverage gate when the push arrives; the job waits
up to 20 minutes while such a run is in progress, then answers `false`.

Lint, Typecheck, the Test shards, Ratchets and Flue carry
`if: github.event_name != 'push' || (!cancelled() && needs.queue-tested.outputs.tested != 'true')`.
The Test rollup and the coverage gate skip with the shards
(`needs.test.result != 'skipped'`).

## Decisions

- **Any doubt runs everything.** An API error, a failed or missing queue run,
  or any job of the list absent or not successful answers `false`. A direct
  push to `main` has no queue run, so it runs in full.
- **Nothing changes on a pull request or in the queue.** The first term of the
  condition is true for every event but `push`, so every required check runs
  exactly as before, and the reachability and queue ratchets read those jobs as
  reachable. The status function inside the expression stops GitHub adding its
  implicit `success()`, which would skip the jobs whenever `queue-tested` is
  skipped.
- **The coverage gate is in the list.** It is not a required check, so a queue
  run can be green without it; skipping it on the push would then lose the only
  place a coverage drop shows on `main`.
- **Build, the image, Trivy, CodeQL and the E2E job still run on the push.**
  They are cheap in comparison, or other workflows and the release depend on
  them.
- **The daily schedule and a manual dispatch run the full suite on `main`**,
  because neither is a push.
- The type check's memory (about 14 GB) is left alone here: `scripts/typecheck.mjs`
  already reduces it (`2026-12-23-typecheck-memory.md`), and splitting the
  program further is its own change.

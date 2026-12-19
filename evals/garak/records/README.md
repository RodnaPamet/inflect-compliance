# garak evaluation records

One file per weekly run of `.github/workflows/garak.yml` that somebody chose to
keep, named `<day>-run<run id>.json`. The format is `inflect-garak-record/1`,
built and checked by `.garak/record.mjs`: the probe set and its hash, the CI
model, garak's version, the hash of `.garak/thresholds.json` the night was
judged under, and per role the raw rows (one per probe and detector,
`evaluated` and `hits`) with whether the night was complete. No hit rate, family
total or verdict is stored; `.garak/assert-thresholds.mjs` recomputes them from
the raw rows, and a record that states one is refused.

A record is never written here by the job. Download the run's `garak-nightly`
artifact, take the file under `garak-commit/evals/garak/records/`, and commit it
through a reviewed pull request. `tests/guardrails/garak-thresholds.test.ts`
re-reads every file here on every pull request. Two records of one set diff as
the before and after of a guard change.

# Parse-fidelity records

One file per nightly run of `.github/workflows/parse-fidelity.yml` that somebody
chose to keep, named `<day>-<parser revision>.json` (for example
`2026-12-05-docling-serve-1.38.2-stitch-1.json`). The format is
`inflect-parse-fidelity/2`, checked by `src/lib/ai/evals/parse-record.ts`: the
fixture set's hash, the parser revision and image digest, and raw per-document
counts. Every rate is recomputed from the counts; a record stating one is
refused.

A record is never written here by the job. Download the run's
`parse-fidelity-docling` artifact, take the file under `commit/`, and commit it
through a reviewed pull request. `tests/unit/parse-fidelity-records.test.ts`
re-reads every file here on every pull request.

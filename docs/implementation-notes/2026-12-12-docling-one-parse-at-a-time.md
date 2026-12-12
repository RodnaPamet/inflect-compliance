# 2026-12-12 — Docling gets one document at a time

**Commit:** see the pull request ("fix(parsing): send Docling one document at a time").

## Design

Two evidence PDFs (20 KB and 650 KB) failed `PARSE_FAILED (UNREACHABLE)` on
the nights of 11 and 12 December, though their index jobs ran inside the
parser window with Docling healthy. The production logs read:

- the three files' delayed `knowledge-index` jobs became due together at
  00:30:00, and the worker (concurrency 5) started all three in the same
  second;
- the kernel OOM-killed `docling-serve` at its 3,072 MiB limit (00:30:33 on
  12 December; 00:32 and 00:33 on 11 December), with both PDFs in flight;
- the container restarts (`on-failure:3`) and needs about 50 s to load its
  models, and the job's retries (30 s, then 60 s) landed while it reloaded.

The fix is a FIFO gate in the Docling client (`inTurn` in
`src/lib/ai/parsing/docling-provider.ts`): a parse dials Docling only when
every earlier parse in the process has its answer. It lives at module level,
because the seam builds a new client for every parse. One worker container
runs every index job, so a process-wide gate is the deployment's. The index
job's retry backoff moves from 30 s to 120 s.

## Decisions

- **Serialise, not resize** (owner, 2026-12-12, of three offered). A larger
  limit would admit two parses of these files and not three, or not a larger
  file; the gate bounds concurrency at its source. Docling's measured
  2,314 MiB peak was for one document at a time on the fidelity set.
- **The wait is bounded**: 15 minutes (`DOCLING_QUEUE_WAIT_MS`), or the
  caller's deadline when sooner. A wait that runs out is a `TIMEOUT` (an
  outage, so the job retries) and sends nothing. The request's own
  deadline starts when its turn comes, so waiting never shortens a parse.
- **A failed parse gives up its turn** (`finally`), and a parse whose wait
  ran out releases its place once the parse ahead of it ends, so the queue
  keeps moving.
- **120 s backoff** is longer than Docling's restart, and the retries still
  land inside the window.

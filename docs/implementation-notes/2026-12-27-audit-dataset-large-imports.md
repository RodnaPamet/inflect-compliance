# 2026-12-27 — Importing millions of rows (Infleqt Audit 6c)

**Issue:** part of Phase 6 of `docs/infleqt-audit-roadmap.md`. The import of 6b,
let loose on large files: 3,000,000 rows from CSV, 200,000 from Excel, 10,000,000
in a workspace. Decisions 192 (the limits), 195 (the worker's memory) and 196 (the
disk) were the owner's, on 26 December.

## Design

```
the turn ── quiet hours or a stopping worker? ─▶ back to the queue until then
   │
check (nothing stored) ─▶ room? ─▶ load, 2,500 rows at least every 250 ms ─▶ seal
   │                      workspace      │  commits do not wait for the disk
   │                      and disk       │
   └── between two batches of either: paused · cancelled · lease lost
```

**The pace** is from the start of one written batch to the start of the next, so
10,000 rows a second, and a slow batch is not made up for. Lines that are only
compared again on a resume are not held to it.

**A commit does not wait for the disk** (`synchronous_commit` off for that
transaction alone). The cursor is in the same transaction as its lines, so a crash
of Postgres loses both or neither, and the resume goes on from what is there.

**Pausing is one function,** `pausedUntil`: from 00:00 to 05:30 UTC, or while this
worker is being replaced. The turn asks it, and so does the loader after every
2,500 rows. The run gives its lease back with the time it goes on (`nextTryAt`), so
nothing is counted and the sweep does not ask early. A summary is one transaction
and cannot stop, so it does not begin unless its ten-minute limit ends before
midnight.

**Room** is asked before the first line and again on every resume. The workspace's
count includes lines of ended imports until they are cleared. The disk must keep
the reserve a large upload keeps (`diskReserveBytes`), after 1,500 bytes a line.

**Cancelling** moves the row to `CANCELLED` and leaves the lease to the run that
holds it. That run finds out at its next write, or within five seconds while it
only reads, and only then does another import get the turn. What was stored is
cleared by the request, and by the sweep if there is more than ten seconds' worth.

**The end** rings one bell for whoever started it, in the transaction that ends it.
The sentence is stock and names no file, client or number.

## The memory gate

The built worker on Node 24.23.0 in a cgroup of 1,024 MB and one CPU, with the heap
at 576 MB, importing 3,000,000 sales lines of 11 columns (358 MB). Beside it, again
and again until it ended: two uploads of 400 MB to finish, a 19 MB document read
(the reader takes 20 MB at most), and an archive of 41 files and 96 MB.

| Run | Import | Peak, not reclaimable | Peak, `docker stats` | Killed |
| --- | --- | --- | --- | --- |
| As production starts it | 6 min 50 s | 764 MB | 964 MB | no |
| The same, replaced once and killed once on the way | 10 min 29 s | 774 MB | 945 MB | only by us |
| With `--max-semi-space-size=8` | 6 min 43 s | 755 MB | 992 MB | no |

**The gate was 940 MB, and it passed: 774.** The second column is what the kernel
cannot take back (the process's own memory and the kernel's). `docker stats` also
counts files that were read twice and stay cached. That part is given back when
memory is short, and it was: nothing was killed, and the limit was never the reason
for a failed allocation. A smaller young generation gained nothing, so the worker's
options stay as they are.

In the second run the worker was told to stop at 1,000,000 rows and was gone within
a second; the import went on after its 30 seconds with nothing counted. At 2,000,000
it was killed outright: the lease lapsed after two minutes, 2,005,000 rows were
compared again, and it finished. All 3,000,000 rows were there once, and their hash
was that of the check.

A file of 3,000,001 rows was refused after 90 seconds, naming the limit, with
nothing stored.

## Decisions

- **The limits are one object.** `DATASET_MAX_ROWS` in `limits.ts`. Taking the large
  limit back is writing 100,000 there twice.
- **A limit's refusal says the limit.** The place kept beside a code was a line; for
  two codes it is now the limit, for `WORKSPACE_FULL` what is held. The page used to
  leave the number out. For Excel it also says that CSV may have more.
- **Progress every five seconds, not every thirty.** The lease is renewed as often. It
  is one small update, and it is what a cancelled check finds out by.
- **A cancelled import rings no bell.** Whoever pressed the button saw it.
- **A summary is not cut short by a deploy.** Its ten cut-offs from 6d cover that.
  Cancelling its statement through PgBouncer could reach another client's.
- **The page's estimate is the pace,** not a measurement: loading 3,000,000 rows took
  5 min 17 s where it says 5 minutes. The check before it, a minute and a half here,
  has no estimate, because nobody knows yet how many rows there are.
- **Section 18 of the design** lists what the owner may still change. Built as it
  says there: nothing from 00:00 to 05:30 UTC, and one import at a time for all firms.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-datasets/limits.ts`, `quiet-hours.ts` | Every number, and the window |
| `src/app-layer/services/audit-dataset-loader.ts` | Pace, pause, room and the ends |
| `…/audit-dataset-pause.ts`, `-room.ts`, `-end.ts` | When to stop, whether it fits, what is said at the end |
| `…/audit-dataset-turn.ts` | When the next turn is, for imports and summaries |
| `…/usecases/audit-datasets.ts` | `cancelAuditDataset`, and what a page needs of a waiting one |
| `…/datasets/[datasetId]/RunningPanel.tsx`, `StopImport.tsx` | The two steps, the wait, and stopping it |
| `prisma/migrations/20270314100000_audit_dataset_cancel` | A cancelled row keeps its lease until the run lets go |
| `docs/runbooks/client-data-imports.md` | `NO_DISK_ROOM` and `STOPPED_REPEATEDLY` |

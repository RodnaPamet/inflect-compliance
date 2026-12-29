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
2,500 rows it reads, those left out too. The run gives its lease back with the time it goes on (`nextTryAt`), so
nothing is counted and the sweep does not ask early. A summary is one transaction
and cannot stop, so it does not begin unless its ten-minute limit ends before
midnight.

**Room** is asked before the first line and again on every resume. The workspace's
count includes lines of ended imports until they are cleared. The disk must keep
the reserve a large upload keeps (`diskReserveBytes`), after 1,500 bytes a line.

**Cancelling** moves the row to `CANCELLED` and leaves the lease to the run that
holds it. That run finds out at its next write, or within about five seconds while
it only reads, and only then does another import get the turn. What was stored is
cleared by the request, and by the sweep if there is more than ten seconds' worth.

**The end** rings one bell for whoever started it, in the transaction that ends it,
if they may still open the page. The sentence is stock and names no file, client or
number.

**A file store that falls silent** is given up on after a minute without a byte
(`DATASET_STORE_SILENT_MS`). The S3 client has no limit of its own, and every sign of
life here comes with a line, so without one the run would keep its place in the worker
until the next release: its lease lapses, but the queue ignores a second job with the
same id. Only the wait for the store is timed. The run counts as one that was cut off.

## The memory gate

`scripts/dataset-memory/run.sh` repeats it. The built worker runs on the Node of
production's own image (`node:24.23-alpine`, 24.23.0, so with its memory allocator,
musl), in a cgroup of 1,024 MB and one CPU, with the heap at 576 MB and five jobs at
once. It imports 3,000,000 sales lines of 11 columns (358 MB) through the queue. Four
kinds of work stay beside it, each begun again as soon as it ends: two uploads of
400 MB to finish, in two workspaces because one of a workspace is finished at a time;
a 20 MB document to index for search, the largest the index reads; and a ZIP of
37 files and 99 MB. The worker's own scheduled jobs run too.

| Run | Start to loaded | Peak of the process | Not reclaimable | `docker stats` | Killed |
| --- | --- | --- | --- | --- | --- |
| The mix | 8 min 16 s | 882 MB | 828 MB | 967 MB | no |
| The mix again | 8 min 12 s | 890 MB | 823 MB | 968 MB | no |
| **The mix, allowed only 940 MB** | 8 min 34 s | 887 MB | 821 MB | 924 MB | **no** |
| The mix, allowed only 900 MB | 7 min 57 s | 868 MB | 850 MB | 899 MB | no |
| The mix, files in a bucket | 11 min 44 s | 904 MB | 834 MB | 835 MB | no |
| The import alone | 6 min 43 s | 625 MB | 571 MB | 571 MB | no |
| 200,000 lines from Excel, alone | 30 s | 618 MB | 560 MB | 566 MB | no |

Adding the lines up afterwards took 19 to 23 seconds more, and 4 for the workbook. In
the last of these runs that was put off until 05:30 UTC, because midnight was near.
Its table held 3,000,000 different lines, and their amounts came to what the generator
wrote.

**The gate was no kill and at most 940 MB, and it passed.** The peak of the process is
the counter the 940 was set by (the prototype's 909 was that one). `docker stats` goes
over 940, because it also counts files that were read twice and stay cached; the kernel
gives those back when memory is short. The runs that were allowed only 940 and 900 MB
settle it without choosing a counter: the same work fitted. For the same reason
`memory.peak` in `VM check` and `VM capacity` will read about 1,024 MiB after a large
import; judge the worker by its anonymous memory and its kills.

What is large at the peak is not the import: alone it held 21 MB of buffers, and the mix
142 to 203. Most of those are the document, which is in memory as bytes, as text and as
the request made of it. The heap reached 400 of its 576.

| | The mix | Import alone |
| --- | --- | --- |
| Longest the event loop stood still, once started | 0.9 to 1.3 s | 209 ms |
| The same, 99 of 100 | 97 to 115 ms | 28 ms |
| How long an empty job waited: median, 95 of 100, longest | 12 to 64 ms, 5 to 15 s, 29 s | 3 ms, 19 ms, 3.6 s |
| Disk: lines and summaries, for good | about 1.2 GB | about 1 GB |

The half-second stops come with each document, not with the import, and the long waits
are the five places all being taken: an import takes one of them for its whole time.
The design wants at most 50 ms and 500 ms of the event loop. The import keeps to
that, the mix does not.

**Stand-ins.** The document parser and the embedding service answered from a small
program, a document of 1,500 passages each time: 1.5 MB of answer, and 3.5 MB, with
the places on the page that docling adds, in the bucket run and the 900 MB one. This
machine's pgvector is 0.6 and was declared 0.8, which storing does not notice; for the
first 16 documents of the first run it was not, so those ended before their vectors.
The bucket was the tests' S3 server, over plain HTTP. Postgres was on the same machine,
without PgBouncer or production's limits. From the second run on the files were on a
volume of their own, because the first try of that run was refused: the disk had 15.1 GB
free where the import wants 15.2. No client's file was used.

**Continuous backup**, on in production since 2026-12-28, copies the database's change
log, and was not part of these runs. By calculation it fits: a full import writes about
2.5 GB of log and its summaries about 1.8 GB, and the backup lets 4 GB of log and 2 GB
of compressed segments wait (`SLOT_CAP_MB`, `SPOOL_CAP_MB`) before its chain has a gap.
The copy can lag by some minutes meanwhile. Measured since: a full import and its summaries
wrote about 2 GB of log together
([6H](2026-12-28-audit-dataset-hardening.md)).

The 20 MB and not the 25 of the design is the index's own limit; a larger document is
refused before it is read. The one reader that takes 25 MB runs in the web app.

An earlier round on the ordinary Node 24.23.0 (glibc) showed two more things, and lower
figures, because its uploads never ran two at once: 774 MB not reclaimable at most.
`--max-semi-space-size=8` gained nothing, so the worker's options stay as they are. And
a worker that was told to stop at 1,000,000 rows was gone within a second; the import
went on after its 30 seconds with nothing counted. At 2,000,000 it was killed outright:
the lease lapsed after two minutes, 2,005,000 rows were compared again, and it finished
after 10 min 29 s. All 3,000,000 rows were there once, and their hash was that of the
check.

A file of 3,000,001 rows was refused after 90 seconds, naming the limit, with
nothing stored.

**Again after the review,** because how the file is read had changed: the mix on the
same Node and allowance took 8 min 27 s and peaked at 872 MB (792 MB not reclaimable,
`docker stats` 972 MB), with no kill, and every line was there once with the right sum.

## Decisions

- **The limits are one object.** `DATASET_MAX_ROWS` in `limits.ts`. Taking the large
  limit back is writing 100,000 there twice.
- **A limit's refusal says the limit.** The place kept beside a code was a line; for
  two codes it is now the limit, for `WORKSPACE_FULL` what is held. The page used to
  leave the number out. For Excel it also says that CSV may have more.
- **Progress every five seconds, not every thirty.** The lease is renewed as often. It
  is one small update, and it is what a cancelled check finds out by.
- **A cancelled import rings a bell only when a colleague stopped it.** Anybody doing
  fieldwork may, and whoever started it was told that they may leave the page.
- **These pages show the reader's own time.** The rest of the product writes UTC. Here
  the page says at what hour an import goes on, and beside it when it began.
- **No second try for a CSV that is too long.** The limit counts every row of the file,
  so no choice helps, and the check takes minutes. The page leads to the request.
- **A deleted workspace's import ends** at its start or before its seal, as if whoever
  started it had left, and nobody is told.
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
| `scripts/dataset-memory/` | The memory gate, to run again before a limit is raised |
| `docs/runbooks/client-data-imports.md` | `NO_DISK_ROOM` and `STOPPED_REPEATEDLY` |

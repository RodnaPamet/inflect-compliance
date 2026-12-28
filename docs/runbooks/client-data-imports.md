# Imports of client data that need an operator

An audit firm imports a client's file into an audit (Infleqt Audit, Phase 6).
Most reasons why an import ends are the auditor's or the client's to put right,
and the page says how. Two are not, and raise the alert `AuditDatasetWorkBlocked`:

| Code | What happened |
| --- | --- |
| `NO_DISK_ROOM` | Storing the file would have left the server's disk under its reserve of 10 GiB (a fifth of a disk under 50 GiB). Nothing of the file is stored. |
| `STOPPED_REPEATEDLY` | Ten runs in a row were cut off without storing one more batch. Nothing of the file is left. |

In both cases no data is lost: the client's file is still on its request, and the
auditor starts the import again with everything already filled in. Production
sends its metrics nowhere yet, so look for them in the logs:

- `VM check`, `log-errors` counts them, each under a component of its own:
  `audit-datasets.disk` for `NO_DISK_ROOM`, `audit-datasets.stopped` for
  `STOPPED_REPEATEDLY`. It prints nothing else of a line, and its count begins
  again when a release replaces the worker.
- Cloud Logging keeps the whole lines, also from before a release. Search for the
  component. For the disk the line has the workspace's id and the bytes, for the
  other the dataset's id.

## `NO_DISK_ROOM`

An import takes about 1,500 bytes of disk a row for good: the row, its
summaries, the nightly copy and the restore drill's copy. Three million rows are
about 4.5 GB. The line in Cloud Logging gives the free, the reserved and the needed
bytes (`freeBytes`, `reserveBytes`, `neededBytes`).

1. Run `VM check`, `disk`. It says how much is free and what fills the disk.
2. If it is images: `VM check`, `images`, then `VM apply`, `prune-images`.
3. If it is the uploaded files: [move them to the bucket](files-bucket.md).
4. If it is the database: ask the firms' partners to delete client data nobody
   needs, or to remove the rows of completed audits. The data's page does both.
5. Otherwise the disk has to grow, which is an owner's decision
   ([sizing](../sizing.md)).

Then tell the firm to try again. Do not lower the reserve: when that disk is
full, Postgres cannot write and the whole product stops.

## `STOPPED_REPEATEDLY`

A run is cut off when the worker is killed or restarts without warning. A deploy
does not count: the worker is told first, the import stops between two batches
and goes on afterwards. Neither do the quiet hours or waiting for a turn.

1. Run `VM check`, `containers`. A worker that started many times in a short
   while is being killed.
2. Look for exit code 137 (killed for memory) or 134 (the heap was full), as in
   [the table of symptoms](../sizing.md). A `memory.peak` near 1,024 MiB is no
   sign of it: that figure counts cached files, which a large import leaves.
3. For memory: the limits of a file are in `src/lib/audit-datasets/limits.ts`
   (`DATASET_MAX_ROWS`), and stand on a measurement of the worker at 1,024 MB. To
   take the large limit back, set both numbers to 100,000 there and deploy.
4. For a summary (`work` is `summary`), the rows are imported and safe. Once the
   cause is gone, a partner or a manager presses "Try again" on the data's page.

## When an import only seems stuck

These are not faults:

- **From 00:00 to 05:30 UTC nothing is imported or added up.** The nightly copy
  and the checks after it run then. The page says when the import goes on.
- **One import or summary runs at a time for all firms.** A full-size one takes
  7 to 12 minutes, and the others wait.
- **Continuous backup falls behind during a full-size import.** It writes about 2 GB
  of the database's change log, in about 120 segments. How long a change waits is how
  long the bucket takes for each of them, which is not known: it was assumed in the
  measurements. With 3 seconds for each, the oldest change waited 3
  minutes; with 6 seconds, 8 minutes. With nothing sent, or the receiver
  stopped, for the whole import, the backup's two caps were not reached: 517 of 2,048 MB
  in the spool, 2,178 of 4,096 MB held by the database.
- **The backup's alert may come during such an import.** It comes when nothing has
  reached the bucket for ten minutes, or when the database holds more than 1,024 MB for
  the receiver. It ends by itself once sending works again. If it goes on for half an
  hour after the import, look at the backup itself: the `continuous-backup` check of
  `VM check`.
- **After a killed worker** the import usually goes on in about two minutes. The
  queue drops a job that was cut off a second time, and then the sweep asks for it
  again: within about a quarter of an hour. If another import has the turn by then,
  it also waits for that one.
- **A file store that stops answering** ends the run after a minute without a byte.
  The run is counted as one that was cut off, and is tried again.

# 2026-12-28 — Imports of client data, hardened (Infleqt Audit 6H)

**Issue:** #6254, the last part of Phase 6 of `docs/infleqt-audit-roadmap.md`. No new
feature: tests against real files, real processes and a real database, the
measurements 6c left open, and two faults put right.

## The faults

**A code with a mark nobody sees was another item.** `canonicalText` trimmed and
normalised (NFC), and refused control characters. A right-to-left mark, a zero-width
space, a soft hyphen, a byte-order mark or a no-break space inside a code passed. The
stock list's `A-1` and the sales' `A-1` were then two items that look the same on every
page, and later work on stock would not have joined them.

- **Marks that show nothing are left out,** by Unicode's own list
  (`Default_Ignorable_Code_Point`) and not by one made here, which had holes.
- **Blanks of any kind and any number are one space,** because a page shows `A  1` as
  `A 1`. Two codes that differ only in that are one item.
- **The joiners U+200C and U+200D** carry meaning in some languages, so a name keeps
  them; in any other text they are refused as a hidden character.
- **A number and a day are read past such marks** (`asSeen` in
  `src/lib/tabular/values.ts`), and any blank parts the thousands. Before, `1` with a
  mark in front of it was refused, and the list of refused rows showed a plain `1`. Three
  marks turn round what stands after them, so that `123` is seen as `321`: with one of
  those the cell is still refused.
- **Not handled: letters of two alphabets that look the same.** `А-1` with a Cyrillic А
  and `A-1` with a Latin one are two items, which is a likely mistake where both keyboards
  are used. Making them one would join codes that are truly different, so later work that
  matches items has to show such pairs to a person.

It costs about 0.3 microseconds a text, where trimming and NFC alone took 0.07: by
calculation 14 seconds of a full-size import. Data imported earlier keeps its lines and
its hash, and still verifies, because verifying reads what is stored. A file with such
marks imported before and again now has two hashes.

**A file with no line end in its first 4 MB was said to be in the wrong encoding.** The
page looks at that piece, and its end falls inside a letter. The auditor was told to
choose another encoding, which cannot help. It is refused as no table now.

## What was proved

| Suite | What it does |
| --- | --- |
| `tests/integration/audit-dataset-hostile-files.test.ts` | 29 cases of hostile, damaged or changed files, through the real reader and import: a refusal by name with nothing stored, or the right data, and the file's own words, of cells taken and of cells refused, in no log, bell or audit row |
| `tests/integration/audit-dataset-interruption.test.ts` | Real worker processes, killed with SIGKILL at random moments, inside a batch's transaction, at the seal and while the summaries are made; their database connections cut; one frozen while another finishes its import; two at one import |
| `tests/unit/tabular/memory.test.ts` | One cell of a hundred million characters, in the header and in a line, read in a process of its own with a heap of 64 MB; a reader that keeps it runs out of memory |
| `tests/integration/audit-dataset-outside-the-edition.test.ts` | Everything the routes and pages of client data call refuses a workspace outside the audit edition, read from their imports, so a new route is asked too |

After every interruption the lines, the totals, the hash and the three summary tables
are compared with an import nobody disturbed. A longer run (`DATASET_KILL_ROUNDS=30`)
killed a worker 92 times over 30 imports of 20,007 lines: 63 times before or during the
import, 6 while the summaries were due, 23 after everything was done. All 30 ended whole.

**The suite can fail.** With a commit put between the cursor and its lines, four of its
seven tests failed; with a resume that stores again what is stored, the import never
ended and the test said so. With the lease taken out of the batch's own write nothing
failed: the primary key and the transaction still refuse a second worker's lines, so
that check is a second lock on the same door. Each of these made a test fail
too: leaving the lines of a failed import, writing the summaries in transactions of their
own, logging the text of a refused cell, and letting two imports run at once.

**The built worker** imported 500,000 rows while its connections to
Redis were cut every three seconds, 474 of them, and it was killed twice with SIGKILL.
Every row was there once, with the file's sum. After the second kill it stood still for
about eight and a half minutes, until the sweep asked for it again: the queue drops a
job that was cut off twice, as the runbook says.

## What was measured

Three full imports of 3,000,000 sales lines (A to C: 358 MB, 11 columns) with their
summaries, each beside the ordinary use of two workspaces, one of an audit firm and one of
Inflect Compliance: 40 reads and 5 writes a second from `scripts/dataset-memory/people.ts`.
Run A had continuous backup sending. Run B had 9,000,000 other lines in the table and
nothing sent for twelve and a half minutes. Run C read the file from a bucket and had
the backup's receiver stopped.

| | Limit | A | B | C |
| --- | --- | --- | --- | --- |
| Start to summaries | 15 min | 7 min 2 s | 7 min 15 s | 7 min 56 s |
| Of these, the summaries | – | 20 s | 27 s | 59 s |
| Reads, 95 of 100: before / check / load / summaries | 500 ms | 23 / 29 / 37 / 49 ms | 24 / 34 / 34 / 48 ms | 23 / 31 / 42 / 46 ms |
| Writes, 95 of 100: the same | 1,000 ms | 63 / 66 / 68 / 73 ms | 66 / 76 / 62 / 91 ms | 63 / 72 / 88 / 139 ms |
| Longest single write, from the check to the summaries | recorded | 184 ms | 778 ms | 273 ms |
| Peak of the worker's process | recorded | 607 MB | 618 MB | 611 MB |

**Inflect Compliance** alone, over the three: reads at most 36 ms at 95 of 100 (before
the import 21), writes 101 (before 49). None of 83,209 calls failed. Its longest
write during an import was the 778 ms above; before one began, a write of the firm's had
taken 1,111 ms in the same run, so the longest ones are not the import's alone.

| | Limit | Measured |
| --- | --- | --- |
| 200,000 lines of Excel, start to summaries | 2 min | 31 s |
| The web app, showing the largest workbook: 34 MB with 47.8 of the 48 MB of shared text | 150 MB more | 45 MB the first time, 68 after five; under 0.8 s each |
| Bytes a line, for good | recorded | 287, and 59 for the summaries |
| Deleting 3,000,000 lines, as the page does | 1 min | 10.6 s |
| Deleting an audit with 3,000,000 lines, by SQL | 2 min | 19 s |
| Purging a workspace of 9,000,000 lines | 10 min | 72 s |
| `pg_dump -Fc` of 12,100,000 lines | recorded | 65 s, 471 MB |
| `pg_restore` of it | recorded | 155 s, 3.7 GB |

**Continuous backup beside it.** The receiver was the script's own command, with half
a CPU and 256 MB; the slot, its cap and the archive timeout were the script's too.

| | A, sending | B, nothing sent | C, no receiver |
| --- | --- | --- | --- |
| Log written: load, then summaries | 1.7 GB, 0.2 GB | 1.8 GB, 0.2 GB | 2.2 GB together |
| Most log kept for the slot, of 4,096 MB | 187 MB | 103 MB | 2,178 MB |
| Most in the spool, of 2,048 MB | 210 MB | 517 MB | 489 MB |
| Oldest change not yet sent | 3 min 5 s | 12 min 45 s | – |
| Everything sent after it began again | – | 8 min 11 s | 8 min 30 s |

So with the bucket or the receiver away for one whole import, the slot reached 53% of
its cap and the spool 25%, and 6c's calculation of 4.3 GB of log was twice too high.

**The backup's own alert may go out meanwhile,** and rightly. Its watch calls it a fault
when nothing has reached the bucket for ten minutes, which run B passed, and when the
database holds more than 1,024 MB for the receiver, which run C passed with 2,178. Both
end by themselves once sending or the receiver is back. Slow sending alone raises neither:
the watch asks how old the NEWEST segment in the bucket is, and the segments go one by one.
In run E below each took 6 seconds: the oldest change waited 8 minutes and everything was
sent 8 min 38 s after the summaries, but the newest in the bucket was never more than 66
seconds old.

**How much the waits depend on what else runs.** Nothing else ran beside A to C. Two more
full imports, with the finished code and without PgBouncer, had other work on the same four
CPUs: a load of 6.8 on average in D, 2.5 in E. The last column is the reviewer's own run,
made apart, at a load of 8 to 9.

| | Limit | D | E | Reviewer |
| --- | --- | --- | --- | --- |
| Start to summaries | 15 min | 7 min 19 s | 7 min 10 s | 8 min 40 s |
| Reads, 95 of 100: check / load / summaries | 500 ms | 42 / 56 / 49 ms | 30 / 38 / 46 ms | 201 / 77 / 120 ms |
| Writes, 95 of 100: the same | 1,000 ms | 104 / 125 / 228 ms | 67 / 81 / 835 ms | 475 / 262 / 658 ms |
| Longest single write | recorded | 1.3 s | 1.8 s | 3.0 s |
| Peak of the worker's process | recorded | 627 MB | 611 MB | 590 MB |

No call failed in any of them. The summaries take about 20 seconds, so only about a hundred
writes fall into them, and a few slow ones decide the figure: from 73 to 835 ms over the six
runs. It stays inside its limit, with little room in E, and is the first one to look at on
the VM. D's backup figures are left out, because two senders ran at once by mistake.

**With the first form of the text fix** another import took 7 min 30 s and
607 MB, with other work on the machine and nobody's calls beside it. Its lines, their sum and its hash were those of the runs before.

## What was real and what stood in

- **Real:** the worker's build of this branch, on the Node of production's image
  (24.23.0, though its glibc build), with 1,024 MB, one CPU and a heap of 576 MB; the
  queue; Postgres 16 with its own settings and disk writes, 2,048 MB and 1.5 CPUs;
  PgBouncer in transaction mode with 25 connections (runs A to C); `pg_receivewal` and the slot.
- **Stood in:** the machine, with 4 CPUs and 15 GB, whose disk was held to 168 MB and
  3,600 operations a second, recalled figures of a 99 GB balanced disk. The upload of
  a log segment: 3 seconds and 40 MB a second each, ASSUMED, in place of `gcloud`,
  which the backup starts twice for each and whose start alone took one second here. How
  long the real one takes is not known, and the time a change waits comes almost wholly
  from it. The bucket of run C: the tests' S3 server over plain HTTP. The 9,000,000 other lines of run B: three times the same data, two of them
  copied by SQL. The people: calls of the usecases, with no web server, browser or
  cache between.
- **Not measured:** anything on the production VM. Nobody can delete an audit in the
  product today, so that figure is for the day somebody can.

**To repeat it:** `scripts/dataset-memory/machine.sh` makes the disk, the database with
its limits and the backup's slot, settings and receiver, stands in for the upload, and
runs `run.sh` in it. Its head says how the disk is held: at the root of cgroup v1's
`blkio`, because a limit on Postgres's own group does not hold back what goes through the
page cache, and nothing says so. What it leaves out:

- PgBouncer: `pool_mode = transaction`, `default_pool_size = 25`,
  `max_db_connections = 50`, `max_client_conn = 200`, as in `deploy/docker-compose.prod.yml`,
  between `DATABASE_URL` and the database.
- Run B's nothing sent: a file `$GATE_DIR/hold`, removed after the time wanted. Its other
  lines: `INSERT INTO "AuditDatasetSalesRow" SELECT` of an imported dataset under the id of
  another.
- Run C: `STORAGE_PROVIDER` and the bucket's settings for `tests/helpers/s3-stand-in.ts`, and
  the receiver's process stopped.
- Deleting is the page's own call, `deleteAuditDataset`; purging is
  `purgeSoftDeletedTenants` in `usecases/tenant-purge.ts`; an audit by SQL is
  `DELETE FROM "Audit" WHERE "id" = …`; the dump is `pg_dump -Fc`, the restore
  `pg_restore` into an empty database, each timed with `time`.

## Decisions

- **The people's calls start on the clock, not after each other,** and are timed from
  when they should have begun. Waiting for a slow one is counted, which a loop of calls
  would hide.
- **The killed worker is the job's own code in a process of its own,** with the hour,
  the disk's size and the queue stated by the test. A test that waits for the real
  two-minute lease would take an hour; it moves the lease's end instead.
- **Joiners are refused in codes and kept in names,** because leaving them out would
  change a word in Persian or Hindi, and keeping them would bring the fault back.
- **The reader takes 500 columns** and says nothing of a wider header. A line with
  something further right is refused, so nothing is lost unseen. Left as it is.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-datasets/kinds.ts` | `canonicalText`, and joiners refused outside names |
| `tests/helpers/client-data-world.ts` | A firm's workspaces with a client's files on the local store |
| `tests/helpers/dataset-worker.ts`, `dataset-worker-process.ts` | A worker process to kill |
| `src/lib/tabular/values.ts` | A number and a day read past marks that show nothing |
| `src/app-layer/services/audit-dataset-preview.ts` | A file with no line end is no table |
| `scripts/dataset-memory/machine.sh`, `backup-sum.mjs` | The disk, the database and continuous backup around a run, and how far the backup fell behind |
| `scripts/dataset-memory/people.ts`, `people-sum.mjs` | The ordinary use beside an import, and how long it waited in each step |
| `docs/sizing.md`, `docs/runbooks/client-data-imports.md` | What an import takes |

# 2026-12-26 — Imported client data: the dataset model (Infleqt Audit 6a)

**Issue:** part of Phase 6 of `docs/infleqt-audit-roadmap.md`; owner decisions 191-197 there.

## Design

A dataset is one import of one file a client gave for an evidence request:
stock, movements, sales, purchase costs or prices, for one audit. It is
complete or it does not exist.

```
canonical lines ─▶ CHECKING   reads all, adds up, hashes; stores nothing
                      │        one bad line: REFUSED, with the list of them
                      ▼
                   LOADING    reads again; 2,500 lines and the cursor per transaction
                      │        the table's own totals and the hash must equal the check's
                      ▼
                   COMPLETE   the only state whose lines anybody can read
```

The loader takes canonical lines and knows nothing of files, so a file (6b) and
an ERP connector (Phase 9) end in datasets that cannot be told apart.

**The hash, version 1.** `H0 = sha256(header)`: the version, the kind, the
columns, the currency, the VAT basis and the days. `Hn = sha256(Hn-1 ‖
sha256(text of batch n))`, with the cells of a line joined by U+001F and each
line ended by U+001E, two characters no cell may hold. The batch size is part
of the version. A line's number is not hashed, so the same data from a CSV and
from Excel hash alike.

**Starting again is a replay.** A run that finds lines stored reads the source
from the start, stores nothing up to the cursor, and must reach the same hash
and the same line number there before it writes one more.

**What a source must give.** Exactly its kind's cells, in line order, nothing in
a column that was not mapped, and text trimmed and Unicode-normalised (NFC,
`canonicalText`). Both passes ask it of every line. A source that breaks it stops
the check, because that is our fault and not the client's file; while loading it
means the source changed. The import of files (6b) uses `canonicalText`, and adds
the check of a line's day against the stated period beside `lineProblem`: until
then nothing checks it.

**The database holds the states.** Triggers admit only the moves of the state
machine, admit lines only while the dataset loads, and refuse every change of a
line for every role. A CHECK holds that COMPLETE's counts and hashes agree. Those
are what the import wrote of itself; that the lines are there is the seal's part,
which adds up the table under the dataset's lock. `app_user` holds no UPDATE and
no DELETE on the lines.

This part has no screen, no job and no file reading: four routes (list, detail,
lines, delete) under `/api/t/:slug/audits/datasets`, audit edition only.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-datasets.prisma`, `prisma/migrations/20270225100000_audit_datasets/` | Eight tables, CHECKs, triggers, row security, grants |
| `src/lib/audit-datasets/kinds.ts` | The five kinds, their columns, what a canonical line is, what a line is worth |
| `src/lib/audit-datasets/{hash-header,limits,refusals,statuses}.ts` | The hash's text, the numbers, the codes, the states |
| `src/app-layer/repositories/AuditDatasetRepository.ts` | The only file that touches the tables |
| `src/app-layer/services/audit-dataset-loader.ts` | Check, load, seal, verify |
| `src/app-layer/services/audit-dataset-cleanup.ts` | Deleting the lines of a dataset that is over |
| `src/app-layer/usecases/audit-datasets.ts`, `policies/audit-dataset.policies.ts` | List, detail, lines, delete, and who may |
| `deploy/vm-check/remote.sh` | The `disk` check names the type of each of the VM's disks |

## Decisions

- **No CHECK judges a value.** A broken CHECK prints the whole row into the
  error and into Postgres's own log. The program validates; the database holds
  keys, NOT NULL and state. For the same reason the loader turns a database
  error into its code before it throws it again.
- **Lines go in as array literals built in the repository.** JavaScript arrays
  cost 1.8 times the processor time and held the event loop for up to 0.4
  seconds (measured). A delegate would write an audit row per call.
- **Status and kind are text with a CHECK, not enums**, because an enum value
  takes two deploys.
- **The dataset names the client's item, never the `FileRecord`,** so a firm's
  retention period can still delete the file. The dataset keeps its SHA-256.
- **The same data found at the seal ends FAILED `SAME_AS_EXISTING`,** not
  REFUSED: refused means the check stored nothing.
- **Clearing chooses the lines by an ordered read and deletes exactly those.** A
  delete by a range of line numbers read the whole dataset at each step while
  Postgres's statistics did not know it yet, as just after an import: 540 ms a
  step instead of 11 at a million lines.
- **The slow-query log prints no value** (`src/lib/prisma.ts`): an insert of
  2,500 lines is slow enough to be logged, and its parameters are the client's
  cells.
- **A saved mapping is left out of the automatic audit trail**
  (`EXCLUDED_MODELS`): an update would record the client's own headers, and the
  trail goes on to the customer's SIEM.
- **Reading is a person's too.** An API key with `audits:read` holds
  `audits.view` and would otherwise read a client's lines.
- **A cancelled audit's dataset can be deleted, a completed one's not.** A
  cancelled audit accepts no change to itself and nothing deletes an audit, so
  its lines would otherwise count towards the workspace for ever.
- **The person who deletes waits up to ten seconds for the lines to go.** If
  they are not all gone, they already cannot be read, and asking again goes on.
  The sweep that finishes it alone comes with the import job (6b).

# 2026-12-27 — Importing a client's file (Infleqt Audit 6b)

**Issue:** part of Phase 6 of `docs/infleqt-audit-roadmap.md`. The engine
first, then its pages.

## Design

```
GET  sources    the client's files on accepted requests
POST preview    the first lines, and how the file is probably to be read
POST datasets   what the auditor stated ─▶ QUEUED, and a job
                                            │
   audit-dataset-import ── the turn ────────┤  another at work: back to the queue
                          asked again ──────┤  person, edition, audit, request, file
                          the loader (6a) ◀─┘  reads the file twice, by its hash
                              │
                 COMPLETE (the mapping is remembered) · REFUSED (the list) · FAILED (a code)
```

**A declaration says how a file is read** (`reading.ts`): the column of each
field, how decimals, days and movements are written, the first and last data line,
and whether lines of another period are left out. `read-line.ts` applies it to one
row, and is pure, so a page shows its sample through the same code as the job.
`declarationProblem` is what the start asks before it stores one.

**One import runs at a time in the whole deployment.** The turn is a lease on the
dataset's own row, taken under an advisory lock (`audit-dataset-turn.ts`). A job
that finds somebody at work writes down when it asks again and goes back to the
queue. That is not a failed attempt and is counted nowhere. A lease that lapsed is
a run that died, and is; so is a run that ended in an error. A stored batch starts
the count again, and the tenth in a row ends the import by name.

**The job trusts nothing of the start.** It resolves the person again and asks for
the edition, the audit, the request and the stored file, then holds every pass to
the SHA-256 recorded when the client sent the file.

**The sweep** (every ten minutes) asks again for an import that is silent with
nobody at work on it, and clears what ended ones left. It ends nothing.

## The pages

Three under `/audits/datasets`: the list of an audit, `new` (which file, then how it
is read) and one import. An accepted request offers "Import data" beside each file
its client sent, and the Audits page's Views menu leads to the list, in an audit
firm's workspace only.

- **One form, no steps.** The file, what it is, its columns, how it is written, the
  first ten rows, one button. What is still missing is one sentence beside the
  button. The state is a pure module (`import-draft.ts`), so every rule of the form
  is tested without a browser.
- **Only what the file leaves open is asked.** The day format is asked when the
  first thousand rows fit two; what `1,250` is in each column that has such a number
  and none that settles it; after a refused try, also what only its check found.
- **A guess is not an answer.** The currency, the VAT and the signs are filled in
  from the headers and the sample, and follow them until the person says otherwise
  (`said`). What the headers say against an answer stands beside it, and is a
  warning of the import.
- **The sample is the job's own reading.** The rows come as text and `lineReader`
  reads them in the browser, so what is shown is what will be stored.
- **Another try starts from the last one**, with the movement types its check did
  not know added to the list. The same data again offers a link, not a try.
- **The server says what a person may do** (`can`, `mayImport`); no page works out
  a permission. The pages refuse on the server through `datasets/load.ts`.
- **A removed attempt leaves the list; deleted data stays in it.** The first never
  was data of the audit. The second was, and a total may have been taken from it.
- **Deleting asks in a dialog.** The rows are cleared at once, so there is nothing
  an undo could bring back.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-datasets/{reading,read-line,currencies}.ts` | What the auditor states, and one row read by it |
| `src/lib/audit-datasets/{header-suggestions,sample-reading}.ts` | What is proposed: the columns from their headers, the rest from the first lines |
| `src/app-layer/services/audit-dataset-file.ts` | A stored file as the loader's source, and which files may be imported |
| `src/app-layer/services/audit-dataset-preview.ts` | The first lines, in the web app |
| `src/app-layer/services/audit-dataset-{turn,run,sweep}.ts`, `jobs/audit-dataset-import.ts` | Whose turn, one run, what is lost |
| `src/app-layer/usecases/audit-dataset-import.ts`, `schemas/audit-dataset.schemas.ts` | Sources, preview, start, refusals, their export |
| `src/lib/audit-datasets/import-draft.ts` | The import page's answers: what is filled in, what is missing, what is sent |
| `src/app/t/[tenantSlug]/(app)/audits/datasets/` | The list, the import and one import |
| `src/lib/hooks/use-tenant-swr.ts` | A page that waits gets its new interval function to SWR |
| `src/lib/tabular/{csv,csv-text}.ts` | The line of a damaged character when a shape was given |

## Decisions

- **The start does not open a workbook.** It reads the first 4 MB of a CSV file for
  its byte-order mark and its `sep=` line. A sheet or header that is not there is
  the job's to refuse (`TABULAR_SHEET_NOT_FOUND`, `HEADER_CHANGED`), so a start
  never waits for somebody else's preview.
- **A refusal of the whole file lists no lines.** The check stopped before its end,
  so its list would look complete and not be. Its line is kept beside the code
  (`TABULAR_ENCODING_MISMATCH:48211`), and the views give the two apart.
- **The list is of reasons, up to 10,000, and never half a line.** Its count of
  refused lines is exact; the page and the file say how many of them are listed.
- **A type column says how what goes out is written.** The design had OUT always
  turned round. Some systems write it negative already, and turning that would
  make every issue a receipt, so it is stated and proposed from the sample.
- **A first data line, beside the last.** A units line under the header would
  otherwise stop every such file.
- **A movement type nobody named is refused also on the day before the period**,
  where only an opening balance may stand. Leaving it out would hide one.
- **`VALUES_MISSING` is said only where the file has a column for the value.** Most
  sales files have no cost, and that is an absent column, not a missing value.
- **A saved mapping keeps no line numbers.** The next file has other lines; its
  headers, number style, day format and movement types are what it shares.
- **The day formats offered are those that fit most of the sample.** A file is
  imported to find its bad dates, so one of them must not hide the format of the rest.
- **The waiting page showed a fault of the shared read hook.** It compared its
  options as JSON, which leaves functions out, so SWR kept the first
  `refreshInterval` function, asked before there was data, and "0 until something
  runs" never started. The hook now watches that function. The external
  assessments and the risk reports pages, written the same way, poll again too.
- **Refusing a bad file is a job that worked.** Only `FAILED` is an error of the
  job, so a client's file raises no operator alert.

- **Decimals are told apart by column.** `1.250` pieces beside `10,50` lev is one
  and a quarter; the style of the amounts proves nothing of the quantities.
- **A totals row is refused by its first word, and a last row that is the sum of the
  rest is a warning.** The first is a reading (`Общо`, `Total`) that a person can
  overrule; the second has no name to go by and may be a coincidence.
- **Dates that Excel may have swapped refuse the file.** An export with `dd/mm/yyyy`
  opened in an American Excel turns 03/04 into 4 March and leaves 13/04 as text. So a
  workbook with both kinds, and no real day after the 12th, waits until somebody
  compared a few with the client's documents (`daysConfirmed`).
- **A CSV row with one cell more is refused, also when the cell is empty.** `1;234,50`
  moves everything after it. Padding is accepted when every row has it.
- **The seal asks once more** whether the request is still accepted and the person may
  still import. It holds the request's row, as every step of a request does, so a
  reopening waits for the seal or the seal sees it.
- **The first sheet that is a table is opened**, at most twelve tried. A cover page
  is empty or one column wide, which no kind of data is.
- **The refusals file always begins with a byte-order mark.** Its values are the
  client's Cyrillic in either language.

## What 6c takes from here

Cancelling, the bell when an import ends, the pace, the quiet hours, stopping on
SIGTERM and the disk and workspace limits. Until then a file has at most 100,000
rows, and somebody who leaves the page looks at the list to see how it ended.

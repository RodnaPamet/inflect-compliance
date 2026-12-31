# 2026-12-26 — No virus check on uploads

**Commit:** the pull request that adds this note

## Design

Owner decision of 26 December 2026 (decision 188 of
`docs/infleqt-audit-roadmap.md`): uploads in Inflect Compliance and Infleqt
Audit are stored without a virus check. CRM and ERP documents use the same
upload code or its pattern, so theirs is gone too. The Islestone project module
keeps the check of its own files, so the `clamav` container, `CLAMAV_HOST`,
`scanBuffer`, `scanStream` and `isClamavAvailable` stay for it alone.

One rule is left, in `isDownloadAllowed` (`src/lib/storage/av-scan.ts`): a file
is blocked only when its stored `scanStatus` is `INFECTED`, whatever the
environment says. Every route and job that serves or reads a stored file already
asked that function; the two that carried a stricter rule of their own (the
knowledge index and its citations accepted only `CLEAN`, and the evidence
screens' copy in `src/lib/evidence-scan.ts`) now ask the same question.

```
upload → type and size → store → SHA-256 → refuse a hash found INFECTED before
       → FileRecord STORED, scanStatus PENDING (the column default)
       → can be opened at once
```

What was removed: the scan in front of every upload, the rescan job and its
route (`/admin/av-rescan`), the scanner's webhook
(`/api/storage/av-webhook`), `AV_SCAN_MODE`, `AV_WEBHOOK_SECRET`, the exposure
report those two wrote when a verdict arrived late, and every "waiting for its
check" text. What stays: `INFECTED` rows stay blocked, `refuseIfHashKnownInfected`,
the quarantine list and its release by an Owner, the scan columns, and the
ledger of who was given which file (`services/file-distribution.ts`).

## Files

| File | Role |
|---|---|
| `src/lib/storage/av-scan.ts` | The one serving rule; the clamd client, for the project module |
| `src/app-layer/services/stored-upload.ts` | Was `scanned-upload.ts`: type, size, store, known-infected hash, record |
| `src/app-layer/usecases/evidence.ts` | Upload and replace without a scan |
| `src/app-layer/usecases/erp/supplier-bills.ts` | A bill's original: no scan, and the known-infected hash it never asked about |
| `src/app-layer/services/knowledge-sources.ts` | Indexes and cites every file not found infected |
| `src/app-layer/services/file-distribution.ts` | Recording only; the exposure report had no caller left |
| `src/env.ts` | `AV_SCAN_MODE` and `AV_WEBHOOK_SECRET` are gone |
| `tests/guards/upload-paths-refuse-known-infected-files.test.ts` | Every caller of `FileRepository.createPending` refuses a known infected hash, but for the import ZIP, which nobody can open; only the project module calls the scanner |

## Decisions

- **New files keep `PENDING`.** It is the column's default, no migration is
  needed, and it is not a false claim: `CLEAN` or `SKIPPED` would say somebody
  decided something. Nothing shows the word to a person: no page, export or
  email prints it. The answers of the evidence reads (the register's, a
  control's and the External auditor's) still carry the column, because the
  screens need to know `INFECTED`.
- **Files already `PENDING` can be opened from the deploy on.** Nothing is
  written to them.
- **PDFs that were never cleared were never indexed for search.** The knowledge
  backfill (the `VM apply` action) queues them once; until it runs, search does
  not know them.
- **A supplier bill now asks about a known infected hash.** Its own scan was the
  only thing that refused such a file. ERP may not import the evidence usecase,
  so it asks the `FileRecord` table itself.
- **Old settings are ignored.** `src/env.ts` does not validate a variable it
  does not name, so a deployment that still sets the two variables starts,
  whatever their values.
- **A rescan left in the queue does nothing.** The worker completes a job with
  no executor as skipped. The job was never on a schedule.
- **The size limit stays at 25 MB.** The scanner is no longer one of its
  reasons; what is left is the request body limit in `next.config.js`.

## Risk

A harmful file is stored and handed on. Whoever downloads it is protected by
their own computer's antivirus and by nothing here. The people most exposed are
an audit firm's auditors, who open files their clients upload, and an External
auditor or a trust center visitor, who opens a file a workspace shares. The
knowledge index, the external NIS2 assessment and the vendor document reader now
parse files no scanner has seen. The first two send a file to the parser in its
own container, which has no way out of its network and reads at most its input
cap, and what it returns passes the AI guard before it is kept. The vendor
document reader does not use that container: `services/pdf-text.ts` reads a PDF
in a thread of the application's own process, stopped at a time and a memory
limit but not cut off from the network.

Not affected: tenant isolation, permissions, the accepted types and the size
limit. The application and the storage bucket's signed link both answer an
uploaded file as an attachment, and the application's own answers carry
`nosniff`. No download of an uploaded file carries a sandbox policy.

## Rollback

Redeploy the previous image, or revert the pull request. There is no migration.
Two things follow, because files uploaded meanwhile are `PENDING`:

- with `AV_SCAN_MODE=strict` those files are blocked until a check clears them;
  with `permissive` they open;
- the rescan (`POST /admin/av-rescan`, one workspace at a time) checks them, and
  needs `CLAMAV_HOST`.

Set both variables again before going back if they were removed.

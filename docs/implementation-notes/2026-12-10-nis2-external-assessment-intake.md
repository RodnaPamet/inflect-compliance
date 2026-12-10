# 2026-12-10 — External NIS2 assessment, step 1: evidence intake

**Issue:** #6287 (epic #6286)

## Design

The NIS2 gap page asks people the 116 gap questions (a self-assessment). An
external assessment takes a client's evidence documents instead, and later
steps judge them against the same questions (#6288), let an assessor confirm
each verdict (#6289) and export the result as a spreadsheet (#6290). This step
builds the container and the intake:

```
/audits/nis2-gap/external          list of assessments, "Assessment" opens one (Admin tier)
/audits/nis2-gap/external/:id      dropzone + files table

upload (one file per request from the page)
  └─ storeScannedUpload: type, size, virus scan before the write, known-infected
     hash, SHA-256 dedup → FileRecord
  └─ Nis2ExternalAssessmentFile (PENDING) + audit row
  └─ enqueue nis2-external-extract (after commit; a refused enqueue marks the
     file FAILED / ENQUEUE_FAILED rather than leaving it PENDING for ever)

nis2-external-extract job
  └─ chunkStoredFile (AV download gate, size cap, hash check, parser,
     guardParsedDocument) — the knowledge store's own reader
  └─ READY + passages (encrypted)   or   UNREADABLE / WITHHELD / FAILED + reason
```

Three tables in `nis2.prisma`: the assessment, its files (each pointing at a
`FileRecord`), and the files' passages (`text` and `sectionPath` encrypted,
Epic B). All three carry the RLS triple and composite `(id, tenantId)` foreign
keys, so no row can point across tenants even from the global client.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/nis2.prisma`, migration `20261210180000_…` | The three tables, CHECKs, RLS, grants |
| `src/app-layer/services/scanned-upload.ts` | The evidence upload's checks without the Evidence row |
| `src/app-layer/usecases/nis2-external-assessment.ts` | Create, list, read, add files, remove, read again |
| `src/app-layer/services/nis2-external-extract.ts` | One file → passages, every ending a named state |
| `src/app-layer/jobs/nis2-external-extract.ts` + registry | The on-demand job |
| `src/app/api/t/[tenantSlug]/audits/nis2-gap/external/**` | Five routes, `audits.view` / `admin.manage` |
| `src/app/t/[tenantSlug]/(app)/audits/nis2-gap/external/**` | List and detail pages |
| `src/lib/security/rate-limit.ts` | `NIS2_EXTERNAL_UPLOAD_LIMIT` (300/min, own scope) |

## Decisions

- **The files never become Evidence** (owner decision 2 of #6286). A raw dump
  of a client's folder is not a reviewed register entry. The bytes still go
  through every check an evidence upload does; `refuseIfHashKnownInfected` is
  now exported from `usecases/evidence.ts` so both paths share it.
- **Separate pages, not a tab.** The NIS2 gap page is not an
  `EntityDetailLayout` and the tab guards ban hand-rolled tab strips, so the
  external assessment is a sibling page reached from the gap page's header.
- **One file per request, per-file outcomes.** Each file gets its own progress
  bar and its own refusal; a request carrying several files reports each as
  added, a duplicate or refused by code, and a bad file never stops the rest.
  Because a folder dump is hundreds of requests, the upload route has its own
  rate-limit scope at 300/min instead of sharing the 60/min mutation budget.
- **Only text-bearing types.** PDF, Word, plain text and CSV. Images and
  spreadsheets are evidence uploads elsewhere but carry no text the evaluation
  could cite, so they are refused by name rather than accepted and never read.
- **Zero is never read.** A file READY with no passages is refused by a CHECK;
  a parse that yields no text is `FAILED / EMPTY_DOCUMENT`. Every non-READY,
  non-PENDING state carries its reason (CHECK), and the page words each code,
  with a sentence naming any code it has no label for.
- **Text the AI guard holds back is WITHHELD and stores nothing.** It is not
  offered "Read again": the guard would hold the same text again.
- **Removing a file keeps its `FileRecord`.** Uploads dedupe by hash, so the
  same bytes may back evidence; the link row and its passages go.
- **Writes are Admin tier** (`admin.manage` at the route, `canAdmin` in the
  usecase), matching who starts a NIS2 re-assessment.

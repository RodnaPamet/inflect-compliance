# 2026-12-13 — CRM CSV import, backend (Inflect Business P03.3a)

**Commit:** `feat(crm): CSV import with dry run, identity review, resumable commit and journalled reversal (P03.3a)`

## Design

```
stage ──► STAGED ──map (dry run)──► READY ──commit (chunks)──► COMMITTING ──► COMMITTED
             ▲          │  ▲                    │  pause / resume                 │
             └─ remap ──┘  └── decide a row ────┘                                 │
                                                         reverse (journal) ◄──────┘──► REVERSED
```

- **Stage** reads the bytes once (`readImportFile`): BOM, strict UTF-8, else a
  single-byte code page guessed from runs of high bytes. Rows are stored with
  their line number and their cells encrypted (`CrmImportRow.stagedCells`).
  The import key is the idempotency key of the whole import.
- **Map** is the dry run. A person confirms which column is which field
  (suggestions come from English and Bulgarian header spellings), then
  `planCrmImport` decides every row with batched reads: reject with a code,
  match on strong evidence, wait for a person, or create.
- **Decide** records one identity decision per waiting row: create, merge
  into a suggested record, the same as an earlier row, or skip.
- **Commit** works in chunks of 25 rows, each its own transaction, under the
  batch lock and then the source lock. Row status is the resume point, so a
  retry, a timeout or two requests at once create each record once.
- **Reverse** reads the journal newest first: links, identifiers and aliases,
  then the records created, each removed only while it is still exactly what
  the import made.

## Files

| File | Role |
|---|---|
| `src/lib/crm/import-file.ts` | Encoding and delimiter detection, CSV parsing, file refusals |
| `src/lib/crm/import-fields.ts` | Fields per kind, header suggestions, mapping checks, the consent-column refusal, reject codes |
| `src/lib/crm/import-rows.ts` | One row read into normalised values and a stable row key |
| `src/app-layer/usecases/crm/import-plan.ts` | The dry-run planner |
| `src/app-layer/usecases/crm/imports.ts` | Stage, map, list, decide, pause, resume, reject export |
| `src/app-layer/usecases/crm/import-commit.ts` | Commit, reversal, the kept-records list |
| `prisma/migrations/20261213200000_crm_csv_import/` | Batch, row, alias and journal tables, CHECKs, triggers, grants, RLS |

## Decisions

- **The import key is the idempotency key; commit needs no version.** Commit
  is safe to repeat by construction (row status), so a stale version would
  only make a retry fail. Mapping, pausing, resuming and starting a reversal
  do take the version the caller read, because each changes what the next
  person sees.
- **Strong evidence only for a match.** An alias of the same source, one
  verified company number, or an address or number together with the same
  name key. An unverified number, a similar name, or an address under
  another name waits for a decision: a shared mailbox is not a person.
- **A row the same as an earlier row waits for it.** Its record is the
  earlier row's, which exists only once that row commits; if the earlier row
  is skipped or rejected, the later one is rejected `MATCH_TARGET_GONE`
  rather than guessed at.
- **An alias wins over a CREATE plan at commit.** A split file committed in
  parallel imports can alias a row after this import was planned; following
  the alias keeps one record per source row.
- **No import ever grants consent.** There is no field to map a consent
  column to, an opt-out column whose header reads as consent is refused, and
  an opt-out records a `*` withdrawal unless the latest fact already is one.
  A reversal never undoes a withdrawal.
- **A match never overwrites.** It adds what was missing (an unverified
  identifier, a link, an alias); the record's own fields stay as people left
  them.
- **Reversal keeps whatever somebody touched.** A created record goes only
  while its version, links, identifiers, aliases, converted leads and timeline
  are the batch's own; the rest is kept and listed for review. Removing a
  created person cascades the timeline entries about it, so an account the
  person was linked to is unchanged again once that person import is reversed.
- **Windows-1251 by runs of high bytes, not by their share of the file.** A
  spreadsheet export is mostly ASCII (identifiers, addresses, numbers), so the
  share of high bytes says little; a Cyrillic word is a run of high bytes,
  and an accented Latin letter sits alone. The guess is reported as uncertain
  so the screen can ask.

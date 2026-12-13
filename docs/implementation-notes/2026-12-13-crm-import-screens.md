# 2026-12-13 — CRM import screens (Inflect Business P03.3c)

**Commit:** see the pull request that adds this note.

## Design

P03.3a built the CSV import and P03.3b put its routes in front of it. This
step adds the screens a person uses to run an import: a list of imports, a
dialog that reads a file, and an import page that walks the batch from
mapping to commit and, when needed, back out again.

```
customer list ── "Imports" (crm.import only) ── crm/imports ── crm/imports/[importId]
                                                   │                 │
                                     NewImportModal (multipart POST)  ├─ Columns: mapping (PUT …/mapping)
                                                                     ├─ Rows: status filter, decide (PUT …/rows/:id/decision)
                                                                     └─ Kept: rows a reversal left (GET …/kept)
```

| Page | Reads | Writes |
| --- | --- | --- |
| `crm/imports` | `listCrmImports` | stage a file |
| `crm/imports/[importId]` | `getCrmImport`, `listCrmImportRows`, `listCrmImportKeptRecords` | mapping, row decisions, commit, pause, resume, reverse |

The page shows one step at a time (`importStepOf`): map the columns, commit,
paused, reversing, done or reversed. Each step's actions are the ones the
batch's status admits, and every change carries the version the page read.

## Files

| File | Role |
| --- | --- |
| `crm/imports/import-ui.ts` | Pure helpers: list and detail shapes, step, row outcome wording, list paths, the import key |
| `crm/imports/page.tsx`, `ImportsClient.tsx` | The list, and the button that opens the upload dialog |
| `crm/imports/NewImportModal.tsx` | Reads a file under a key minted when the dialog opens |
| `crm/imports/[importId]/page.tsx`, `loading.tsx` | Server read of the batch, its first page of rows and, after a reversal, what it kept |
| `crm/imports/[importId]/ImportDetailClient.tsx` | The step, its actions, the commit and reversal loops, and the rows list |
| `ImportMappingPanel.tsx`, `ImportRowsPanel.tsx`, `ImportDecisionModal.tsx`, `ImportKeptPanel.tsx`, `ReverseImportDialog.tsx` | Mapping, rows, one row's identity decision, kept records, the reversal confirmation |
| `crm/_shared/crm-ui.ts` | `crmSend` now returns the refusal reason beside the message |

## Decisions

- **One import key per open dialog.** The key is minted when the dialog
  mounts and kept across retries, so a second click or a retry after a
  dropped connection returns the batch the first request made. Opening the
  dialog again mints a new key: that is a new import.
- **Refusals are worded by reason.** The file refusals (too large, too many
  rows or columns, unreadable encoding, no header and so on), a reused key
  and an invalid source name are translated from `details.reason`; anything
  else shows the server's message. The upload's own client checks cover only
  what the form can know: a file and a source name.
- **Commit and reversal are loops of bounded calls.** Each call does one
  chunk and returns; the page calls again until the batch leaves COMMITTING
  or REVERSING, or until 40 calls, so a large file never holds one request
  open and a closed tab resumes where it stopped. A commit that stops on
  rows waiting for a decision says how many.
- **The decision dialog offers only what the row allows.** Merge into one of
  the plan's suggestions, the same record as an earlier line (when the plan
  found one), create, or skip. A suggestion the person cannot see is never
  offered: the plan never returns one. The plan's basis is explained for the
  weak matches (similar name, unverified number, shared contact, same line,
  contact and name).
- **Reached from the customer list, not the module rail.** Navigation cannot
  be filtered by a key, and most CRM users do not import; the customer list
  shows the link only to holders of `crm.import`, and the pages refuse
  everyone else.
- **Three new primary buttons.** Read the file, Save decision and Commit
  are each the one action of their surface. The mapping save and the list
  trigger are secondary, so the primary ceiling moves by three, with the
  reason beside it.

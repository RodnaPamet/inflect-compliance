# 2027-01-01 — A request reopened after its file was imported is said

**Commit:** `feat(audit): say when the request client data came from was reopened after the import`

## Design

Client data is imported from a file on an accepted evidence request. An auditor can reopen that request later. Until now
nothing said so on the data, nor on the counts and figures made from it. This is order 1 of F3's plan in
`docs/reasoning/ROADMAP.md`. It reads only: no column, no setting, and nothing is blocked.

**Why two stamps are enough.** An import may only start from an accepted request, and it asks again with the request's
row held when it is completed (`noLongerAllowed`). The only way out of accepted is a reopening. So when `decidedAt` of
the request is later than `createdAt` of the dataset, the request was reopened after the import started.

| The request now | What is said |
|---|---|
| Accepted, last decided before the import started | Nothing |
| Open, submitted or returned | It was reopened, when it was last sent back to the client, and that it is not accepted now |
| Cancelled | It was reopened, and when it was cancelled |
| Accepted again, and the client added something since the import | It was reopened, when it was accepted again, and how many files and links were added |
| Accepted again, and nothing was added, or only the very same file | Nothing |

**Why it goes away.** The question behind the notice is whether this file is still what the client stands by. A client
cannot take an accepted file off a request. So once an auditor has read the answer again and accepted it with nothing
added, the answer is yes. When something was added it may replace the imported file, and only a person can tell. That
case stays, as information and no longer as a warning.

**Where.** `readRequestsReopened` is the one read: one query for a page, and a second only when a request was accepted
again. The list of client data, one dataset, a test count, a valuation, slow-moving stock, a comparison, a cut-off test, a margin,
the balance in the accounts and the Inventory page all carry its answer. The Excel files of a count, a valuation, slow-moving
stock and a comparison have it as a row of their first sheet. A comparison names its count's list too. Work that was set aside
says nothing, because nobody relies on it.

## Files

| File | Role |
|---|---|
| `src/lib/audit-datasets/request-reopened.ts` | The rule and the sentence. Pure |
| `src/app-layer/services/audit-dataset-request-reopened.ts` | The one read, for a page or a piece of work |
| `src/app-layer/repositories/AuditDatasetRepository.ts` | Its two queries |
| `src/app-layer/usecases/audit-datasets.ts`, `audit-inventory*.ts`, `services/audit-inventory-*runs.ts` | Each view carries `requestReopened` or `requestsReopened` |
| `src/app-layer/usecases/audit-inventory-*-export.ts` | The row in the four Excel files |
| `src/app/t/[tenantSlug]/(app)/audits/datasets/_components/RequestReopenedNotice.tsx` | The notice, on every page |

## Decisions

- **What the rows cannot show is not claimed.** `decidedAt` is written over by each return and each acceptance, so after
  one of those the reopening's own time is gone from the row. The sentence therefore says "was last sent back on", never
  "was reopened on". The audit trail has the time of each step. It is not read here, because a page would then depend on
  rows that are written in a transaction of their own.
- **A changed note is not said.** The client's note is written over when they submit again. If they only changed the note,
  the request reads as accepted again with nothing added, and the auditor who accepted it has read it.
- **A file that was since deleted counts as added.** Its hash went with it, so it cannot be told to be the same file. An
  audit whose client sent the same file twice can therefore start to show the notice when that file's keeping period ends.
- **"After the import started", not "after the import".** A request can be reopened and accepted again while an import
  waits its turn. The stamps then look the same, and the wording is true of both.
- **The same moment says nothing.** When both stamps are equal, nothing shows which came first.
- **The lists of counts and calculations do not show it.** They are read from summaries without the data's request. The
  page of each one does.
- **No way to dismiss it.** That would be a write, and a person's decision to record. It waits for an audit firm that uses
  the product to ask for it.
- **The way back** is to revert the commit. Nothing is stored.

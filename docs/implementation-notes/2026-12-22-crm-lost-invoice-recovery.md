# 2026-12-22 — Recording a lost book invoice's attempt again (Inflect Business, P13 follow-up)

**Commit:** see the pull request that adds this note.

## Design

After a database restore CRM stays held until its checks pass. An invoice the
lost timeline issued through an accounting connection is still in the book
under its attempt's tag, and the restored database holds no attempt with that
tag, so PROVIDER_RECORDS fails `BOOK_TAG_UNRECORDED`. The hardening review
found that no product action could clear it.

`usecases/crm/invoice-recovery.ts` adds the act, for a person holding
`crm.finance_review`:

- `listCrmLostBookInvoices` runs the search the restore check runs
  (`searchUnrecordedBooks`, now shared by both) and shows each unrecorded
  invoice with the entries that have its currency and gross.
- `recoverCrmLostBookInvoice` takes the connection, the invoice (its book id
  or its tag), the entry, the entry's version and a command id. The book is
  read outside any transaction: the whole search, then the invoice itself. One
  transaction then writes the attempt under the lost tag, takes a queued entry
  to ISSUING on the connection, and settles the attempt ACCEPTED with the
  effective link and the LINKED entry through `linkAttemptInTx`, the function
  an ordinary issue settles through.

| Entry's status after the restore | What the act does |
| --- | --- |
| QUEUED | records the attempt and links it |
| ISSUING, on this connection, no open attempt | the same, numbered after the last attempt |
| ISSUING, with an open attempt | 409 `CRM_INVOICE_ATTEMPT_OPEN`: reconcile it first |
| ISSUING, on another connection | 409 `CRM_INVOICE_ISSUER_LOCKED` |
| HELD | 409 `CRM_INVOICE_INTENT_STATE`: finance releases it first |
| HANDED_OFF, LINKED, IN_REVIEW | 409 `CRM_INVOICE_INTENT_STATE`: another invoice or issuer already stands for it |

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261225100000_crm_invoice_attempt_recovery/` | `recoveredFromBookAt`, the widened CHECK, the guard's one new branch, a deferred trigger |
| `src/app-layer/usecases/crm/invoice-recovery.ts` | the list and the act |
| `src/app-layer/usecases/crm/invoice-issue.ts` | exports what both share; the restore check's search returns the records it found |
| `src/app/api/t/[tenantSlug]/crm/finance/book-recoveries/route.ts` | GET and POST |
| `src/app/t/[tenantSlug]/(app)/crm/finance/{LostInvoices,RecoverInvoiceModal}.tsx` | the notice on the finance queue and its dialog |
| `docs/runbooks/crm-pilot.md` | the step that used to say "escalate" |

## Decisions

- **The attempt has a new id; the tag is kept.** A tag is random and never
  named the attempt's row, so the lost id cannot be read back. The tag is what
  the restore check compares.
- **A marker column, not a relaxed guard.** The attempt guard requires a
  connection in use with writes on, because an attempt is about to be sent. A
  recovered attempt sends nothing and must work with writes off, which is how
  an operator leaves a book during a hold. `recoveredFromBookAt` admits it
  only while CRM is held, and a deferred trigger requires it to be ACCEPTED
  when its transaction commits, so the marker cannot open an attempt that is
  then sent.
- **`requestHash` is the hash of what the book showed.** The request that made
  the invoice was lost with the database. The marker says which of the two a
  hash is.
- **Only while CRM is held.** The hold gives the restore point the search
  starts from, and it is the only time an unrecorded tag has this meaning. A
  command already recorded still replays after the release.
- **One tag, one invoice.** Two invoices in the book with one tag are refused:
  recording either would clear the check for both and leave a second bill
  unexplained.
- **Candidates by figures, nothing chosen.** Two entries can share a gross.
  The dialog marks the entry whose account is linked to the invoice's customer,
  and preselects none, not even a single one.
- **A concurrent recovery waits on the tag.** An advisory lock keyed on the tag
  is taken before the entry's row lock, so two people recording one invoice on
  two entries leave one attempt, and the second gets
  `CRM_INVOICE_RECOVERY_TAG_RECORDED`.

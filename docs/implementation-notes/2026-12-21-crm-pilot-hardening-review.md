# 2026-12-21 — CRM pilot hardening review (Inflect Business P13.H)

**Commit:** see the pull request that adds this note.

## Design

P13.H asks for an independent check of P13.1 and P13.2 (the scoped migration
export and its reconciliation, the cutover and deletion rehearsal, and the
restore hold) and an attempt to disprove the pilot's release gate. Its
challenge is "Restore causes duplicate outreach": yesterday's database comes
back while the providers remember a newer history. The lost timeline handed
a finance entry off by hand, issued another through a book, stopped an
address at the marketing sink and erased a contact, and the restored
environment has lost one stored offer's object. Dispatch must stay off until
deletion, suppression and provider records reconcile; a missing object must
fail the drill; the restore time and the checksums must be recorded.

`tests/integration/crm-pilot-review.test.ts` runs it through the real
usecases with row-level security live, the synthetic accounting book, the
simulated marketing sink and the test object store, on three workspaces:
CRM alone (an explicit organization granted CRM only), another
organization's CRM workspace, and a legacy workspace without CRM. The
restore is simulated as earlier reviews do: the rows CRM wrote after the
backup are removed with triggers off, and the finance entries' status,
version and issuer columns are put back; the book, the sink and the object
store are not restored, because the providers remember.

| Check | What holds |
| --- | --- |
| First attempt | after the hold is placed nothing is published from the outbox; a handoff is 409 `MODULE_DISPATCH_HELD`; DELETIONS names the erased contact, SUPPRESSIONS passes only after replaying the sink's stop, PROVIDER_RECORDS names the entry the lost timeline handed off, OBJECTS names the missing document; the release is 409 `CRM_RESTORE_CHECKS_FAILED` |
| Retry | the same codes, the same refusal, and still nothing published |
| Recovery | the erasure applied again, finance holds the handed-off entry (`DUPLICATE`), the object put back from its copy: the release passes, the held events are published once, and the entry is never handed off a second time (`CRM_INVOICE_HANDOFF_EMPTY`) |
| Times and checksums | the hold keeps the restore point, the hold and release times and the last checks; the OBJECTS check's digest equals SHA-256 over the stored `<id>:<sha256>` lines |
| A lost book invoice | an invoice issued through a book in the lost timeline keeps the hold (`BOOK_TAG_UNRECORDED`), also after a manager switches the book's writes off; issuing again is refused and the book still holds one invoice |
| Isolation | another workspace's hold is not this one's; a workspace without CRM reaches no restore hold (404) |

## Findings

**Defect 1, fixed: the drill recorded no checksum.** The phase asks the
drill to record its checksums; the OBJECTS check counted objects and named
the failing ones, but kept nothing an operator could compare later. The
check now carries `digest`, SHA-256 over the sorted `<id>:<sha256>` lines of
every object it verified, stored with the hold's last checks.

**Defect 2, fixed: switching a book's writes off hid a lost invoice.** The
search for invoices the restored database does not know read only
connections with writes on, or named by an attempt. The restore removes the
lost timeline's attempts, so a manager switching the book's writes off
during the hold removed it from the search and the check passed. The search
now reads every connection of a provider that may issue
(`CRM_ACCOUNTING_ISSUING_PROVIDERS`), stopped ones included, and reports a
book past its cap of 100 as unread rather than clean.

**Defect 3, fixed: a hand-off of the lost timeline was handed off again.**
A manual hand-off leaves its trace in the file finance downloaded, not in a
provider CRM reads back, so after the restore the entry was queued again and
nothing stopped a second hand-off once the hold was released. The manifest
gains `handedOff` (entry ids, contract unchanged: an older manifest reads as
none), and PROVIDER_RECORDS fails `HANDED_OFF_ENTRY_QUEUED` while a named
entry is queued. Finance holds it (`DUPLICATE`) before the release.

Each fix was mutation-checked: removing it turns its case in the review
suite red.

## Decisions

- **A lost book invoice keeps CRM held, and no product action clears it.**
  No verb records the lost attempt again from the book's tag and read-back
  figures, so the hold stays until an operator escalates. Sending stays off,
  which is the safe side; the smallest corrective change is a finance verb
  that re-records the attempt. Listed as an owner decision.
- **The manifest stays `crm-restore-manifest/1`.** `handedOff` is optional
  and a manifest without it reads as naming none, so a stored hold parses as
  it did.
- **Production restore drills are not run here.** Restoring the encrypted
  production backup and timing it is an operation on the production estate,
  blocked for this build; the suite proves the gate on a simulated restore.

# 2026-12-21 — The request screens' defects (Infleqt Audit 4UH, first of three)

**Commit:** see the first pull request for #6460.

## Design

A read-only review of 4Ua to 4Up found about twenty defects. This change fixes
them; the edition gates, the phone and the Bulgarian wording are the second pull
request, the refusal proofs and the browser test the third (decision 169). Most
of the code is shared, so the fixes reach Inflect Compliance too (decision 171).

Five rules carry most of it.

**An edit is measured from what the person loaded.** The form keeps the request
it was filled from (`filledFrom`), sends only what differs from it, and names
its `updatedAt` (`expectedUpdatedAt`). `updateEvidenceRequest` refuses a request
that moved since (409 `EVIDENCE_REQUEST_CHANGED`), and its `updateMany` carries
the version it read. An edit of the people alone moves `updatedAt`, and so does
a client manager adding a colleague, because both change what an older form
would put back. The form also starts from the newest read while nothing was
typed, tells the person at once when the request changes under what was typed,
and treats a refusal as success when the request already holds what was typed
(their own save, whose answer was lost). The field is optional: an API caller that leaves it out is
judged against the request as it is now, as before.

**A request nobody was ever sent is the auditors' own, cancelled or not.**
`neverSent` / `NEVER_SENT_WHERE` (a draft, or cancelled with no `openedAt`)
replaces "status is DRAFT" in every read, the dashboard, the tag list, the
comments and the bell, so cancelling a draft tells nobody and shows it to nobody
new.

**A closed audit reminds nobody.** `LIVE_AUDIT_STATUSES` in
`src/lib/audit-lifecycle.ts` is the one list, read by the due reminder, the
client's Monday summary, the deadline digest, My Day, both dashboards and the
compliance calendar (which keeps what was answered).

**A list past its cap is narrowed in the database.** The lists filter in the
browser. Past 500 requests the first read is cut, so it now keeps the newest
audits, names every audit that has requests, and the screen reads again with the
audits and statuses chosen (`listNarrowing`). The Excel export narrows the same
way before it judges its own cap.

**A client's act decides from a locked row.** Every client write takes the
request's row `FOR UPDATE` before reading the status, the restrictions and the
people it decides from, so an upload cannot land after the submit it raced.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-evidence-requests/rules.ts` | `neverSent`, `NEVER_SENT_WHERE`; `maySeeEvidenceRequest` takes the request, not its status. |
| `src/lib/audit-evidence-requests/list-filter.ts` | `listNarrowing`, `listNarrowingQuery`: what a list past the cap asks the database for. |
| `src/lib/audit-evidence-requests/find-replace.ts` | Plans the text as it will be stored; an unchanged text is no match. |
| `src/app-layer/usecases/audit-evidence-requests.ts` | The version check, the narrowed list, the batch creation, copy forward's primary and dropped fields. |
| `src/app-layer/usecases/client-evidence-requests.ts` | `lockVisibleRequest`, the client's narrowed list and export. |
| `src/app-layer/jobs/evidence-request-release.ts` | Opens in batches, each emailed at once; a failure costs only its own draft. |
| `…/audits/requests/_components/RequestFormPage.tsx` | `editBody`, the stale notice, "Load the latest". |
| `…/audits/requests/_components/use-pending-removals.ts` | A tag, link or note put back during its Undo window stays. |

## Decisions

- **Measured, not assumed: importing 500 requests failed.** Its transaction
  expired at five seconds and wrote nothing. A longer timeout alone made it 33
  seconds (a copy 44), holding the audit's number sequence throughout. The
  import and the copy now take their numbers together and insert the requests
  and their people in one statement each, and write the audit rows after the
  commit, so the number sequence is held for the inserts alone: 3.4 seconds.
  The bulk acts also carry a 60-second limit, for a slower server.
- **A find and replace changes fifty requests a transaction.** A changed request
  stays locked until its transaction ends, and a client's answer to it now waits
  for that lock. Each request is decided, compared and audited on its own, so
  nothing needed them to be one act; the act's own audit row says what it did,
  one stopped part-way included.
- **A scheduled release emails each batch of a hundred as soon as it opens**,
  and finds an unfit draft by halving. One email for a whole group would be lost
  for good if the worker stopped first, because an opened request is no draft
  and no later run looks at it.
- **The removals that wait behind Undo are kept outside the component**, by the
  list's address. The toast's delayed action outlives the panel, so a person who
  leaves the tab and returns must still find the row hidden and be able to put
  it back.
- **The primary is written first, not moved afterwards.** The database makes the
  first person on an empty side its primary, so a batch orders the insert and
  keeps `createdAt` in the order given.
- **A Client gets none of the firm's daily digests**, not only the deadline one:
  each links to pages a Client is refused. The daily due email and the Monday
  summary are the client's own and stay.
- **A release whose scheduler may no longer open requests is a failure, not a
  retry.** The date is cleared and the owners are told (decisions 136, 138). An
  unknown error still leaves the draft for the next hour.
- **Only the audit you act from must be open to relate two requests.** Decision
  160 allows any two requests of the workspace; both had to be open, so this
  year's request could not point to last year's.

## Left as it is

- "Overdue" is judged by the UTC day, so it lags Sofia by two or three hours
  after midnight.
- Comments written on a draft are seen by the people asked once it opens
  (decision 21).
- "My requests", "Overdue" and the search text are not applied by the database:
  a person with more than 500 matching requests who narrows by those alone still
  sees a cut list, with the notice.
- While a removal waits in its Undo window it still counts towards a request's
  limit of ten tags or twenty related requests.
- A cancelled-request bell stored before this change keeps its old link.

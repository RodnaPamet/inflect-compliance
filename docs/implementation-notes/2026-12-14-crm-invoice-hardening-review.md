# 2026-12-14 — CRM invoice handoff hardening review (Inflect Business P07.H)

**Commit:** see the pull request that adds this note.

## Design

P07.H asks for an independent check of P07.1 to P07.3 (the handoff of
accepted quotes to finance's books, accounting connections and issuing
through them, the invoice status and balances, and their screens) and an
attempt to disprove its regression: "a timeout creates a second invoice". The
challenge is a test issuer that accepts the request and drops its reply,
followed by a manual export and a route switch for the same accepted
revision. The release gate is two accepted quotes worth €7,900 and €12,600
becoming exactly two instructions totalling €20,500, with a pending third
excluded, replays adding nothing, and uncertain results visible and blocked.

`tests/integration/crm-invoice-review.test.ts` runs it through the real
usecases, routes and job admission, with row-level security live, on three
workspaces: ALONE (an explicit organization granted CRM only, so GRC, Audit
and ERP are off), SWITCHED (the same organization, a workspace that opts out
and back in) and LEGACY (an organization never granted CRM). The book is the
synthetic test company's, kept in the database (`FIXTURE` provider); its
faults (a dropped reply, a crash after storing, an answer with no id, a
transport timeout) are set per request. A real provider gets the unreachable
transport, so nothing leaves the process. The issuing brake and the grace
period are held through their leaf module, so the recovery needs no edit to
the code under test.

| Check | Where | What holds |
| --- | --- | --- |
| The challenge | ALONE | the book stores the invoice and the reply is dropped: attempt 1 is UNKNOWN (`TIMEOUT`), the entry ISSUING, locked to its connection; the same click replays attempt 1 and sends nothing; a new click is 409 `CRM_INVOICE_ATTEMPT_OPEN`; offering the revision again returns the one entry (`EXISTING`); the manual export leaves it out (`ISSUING`), a handoff of it alone is 409 `CRM_INVOICE_HANDOFF_EMPTY`, and a handoff beside a clean entry takes only the clean one, whose CSV does not name it; a typed invoice number is 409 `CRM_INVOICE_ISSUER_CONNECTION`; a hold is 409 `CRM_INVOICE_INTENT_STATE`; another connection is 409 `CRM_INVOICE_ISSUER_LOCKED`, and still refused after the grace period, with issuing paused and with the first connection's issuing switched off; the entry stays in the ISSUING list with its attempt UNKNOWN, offering reconcile and nothing else |
| The proof | ALONE | finance links the attempt to the invoice the book tagged with it (the provider's reference): one invoice in the book, none at the other connection, one link (`PROVIDER`), one ACCEPT decision, one entry per revision, the attempt history `[1, RESOLVED_LINKED, finance]`, events OFFERED, ISSUE_STARTED, LINKED, one `CRM_INVOICE_ATTEMPT_RECONCILED` audit row; with issuing back on, both alternate paths stay refused and the export reads `LINKED`; no notification, email or module outbox row |
| The gate | ALONE | offering the €7,900, €12,600 and pending revisions creates two and excludes the third (`NOT_ACCEPTED`); another person's replay finds the same two; stored gross 790,000 + 1,260,000 = 2,050,000 cents; the preview's totals are one EUR row of two, 17,083.33 net, 3,416.67 tax, 20,500.00 gross; issued and issued again under the same commands, the book holds exactly those two invoices from two attempts, and the next preview has nothing; the pending quote has no entry |
| Native ERP is not an issuer | ALONE | an `app_user` UPDATE setting `issuer = 'ERP'` is refused by the database: only MANUAL and CONNECTION exist until P27 |
| Duplicate click | ALONE | two concurrent requests under one command make one attempt and one invoice; the click again replays it ACCEPTED |
| Crash after the book accepted | ALONE | the attempt is left DISPATCHING; the same click names it and sends nothing; a new click is refused; after the grace period it reads UNKNOWN and is linked by the provider's reference; one attempt, one invoice |
| Partial batch | ALONE | a timed-out, a held and a ready entry: the batch holds the ready one only (`ISSUING`, `HELD` excluded, €12,600); the same batch again is empty; the timed-out one stays UNKNOWN, the held one HELD at its version; released, it goes in the next batch |
| €4,800 after €1,800 then €3,000 | ALONE | the book's readings move UNPAID 4,800 → PARTIAL 3,000 unpaid (1,800 settled) → PAID → the €3,000 reversed: PARTIAL 3,000 unpaid; a book outage is `UNREADABLE`, records nothing and keeps the last reading; history newest first 3,000 / 0 / 3,000 / 4,800; one invoice, one attempt, one link |
| Stale balance | ALONE | a finance check older than 24 hours shows PARTIAL 4,900 with `stale: true`, never zero; a hand-recorded invoice is never read from a book (409 `CRM_INVOICE_BALANCE_NOT_CONNECTED`); a fresh check reads PAID |
| Ambiguous match | ALONE | the book stores B's invoice and answers with no id; A's invoice has the same figures: linking B to it is `INVOICE_ON_ANOTHER_INTENT`, declaring B not issued is `TAGGED_INVOICE_FOUND`, a new issue is refused; two invoices in the book; B is then linked by its own tagged invoice, and the book still holds two |
| Recovery, rehearsed | ALONE | issuing paused and the connection's issuing off: neither the pending nor an untouched entry can be issued; the pending attempt stays UNKNOWN and is reconciled by the book's reference; the untouched entry goes to the manual route with its external issuer and reference; each has one effective link and reconciles; `app_user` cannot delete an attempt, a link or the book's invoice; issuing back on, both read LINKED, cannot be issued, and the book holds one invoice from one attempt |
| Stale permissions | ALONE | a finance reviewer demoted to editor between reading and acting is refused (403) the issue, the preview, the queue and the connections at the next request; a seller is refused issuing and refreshing; restored, the reviewer issues |
| The real routes | ALONE, a workspace key | all 22 P07 route handlers are 403 (finance is a person's, `crm.finance_review`); a GRC route is a 404; CRM search for the invoice's reference returns its five keys, all empty |
| Missing grant | LEGACY | the 22 route handlers are 404 with a key; 24 P07 usecases and CRM search refuse a real and a forged context with `MODULE_NOT_GRANTED`; no P07 row written; a CRM job is not admitted (`MODULE_NOT_HELD`) |
| Switched off | SWITCHED | after the opt-out, a context built before it is refused for every P07 usecase, the routes are 404 and a CRM job is not admitted; after opting back in, the entry reads LINKED at the same version, its attempt ACCEPTED, the same balance reading, an identical CSV, one invoice in the book, and the job is admitted |

## Findings

No defect. The review needed no change to the code under test.

Checked and not a defect: an entry is locked to its first issuer the moment
an attempt starts (`issuer`, `issuerConnectionId`), so neither the handoff,
a typed reference, a hold nor another connection can take it while the
attempt is unresolved; the entry row is locked and the attempt written
before any request is sent, so a duplicate click makes one; an UNKNOWN or
DISPATCHING attempt is resolved only by reconciling it, an invoice already
linked to another entry is never taken, and "not issued" is refused while the
book holds an invoice tagged with the attempt; a book read that fails records nothing; no P07 usecase enqueues
a job, writes a module event or a notification, so switching CRM off leaves
nothing to run later; CRM search returns no invoice; the handoff CSV is the
only P07 export, and it is behind `crm.finance_review` and the module gate.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-invoice-review.test.ts` | The review suite above |

## Decisions

- **Mutation-checked.** Letting the handoff take an entry that is ISSUING
  (`invoice-handoffs.ts`, the `status !== 'QUEUED'` exclusion) fails the
  challenge. Removing the issuer lock in `invoice-issue.ts` fails it too, and
  shows the second layer: the route switch is then refused for the open
  attempt (`CRM_INVOICE_ATTEMPT_OPEN`) instead of the lock, and the case
  asserts the lock's reason.
- **The first attempt, the retry and the recovery are compared in one
  case.** The first attempt stores one invoice and records UNKNOWN; the
  retry of the same command replays it, and every other path is refused;
  the recovery resolves it by the provider's reference and leaves one
  invoice, one link and the attempt history. The crash drill repeats the
  comparison from DISPATCHING.
- **Scope.** The P07 range (P07.1a to P07.3c) adds no package, no
  application, no video file, no organization grant writer, no job, no
  module outbox event and no notification; it adds no ownership-map row
  (its routes are under CRM's own `crm/` and `admin/crm` roots); the
  module-boundary lint, the six module guardrails, the module policy and
  permission-key tests and the edition route walk pass.
- **Residual risks, for the owner.** The book's closing figures (its time,
  units and what a reversal reads as) are not checked by an accountant. A
  book reading's source time is the time Inflect read it. A balance is stale
  after 24 hours and the history keeps 500 readings. An unreadable book
  writes an audit row on every refresh. Native ERP issuing does not exist:
  P27 must widen the issuer CHECK for new entries only, never move an entry
  already locked to MANUAL or CONNECTION. The only provider is the synthetic
  one; a real provider's tag and closing endpoints are unproven.
- **Verdict BLOCKED on production proof only.** Every local check passes.
  CRM is not switched on for any production workspace and no real
  accounting provider is connected, so the proof by direct URL, API key and a
  real book waits for the rollout, which stays off.

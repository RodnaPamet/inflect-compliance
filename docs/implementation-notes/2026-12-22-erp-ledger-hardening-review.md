# 2026-12-22 — ERP general ledger hardening review (Inflect Business P15.H)

**Commit:** see the pull request that adds this note.

## Design

P15.H checks P15.1 to P15.3 on their own: the chart of accounts and
dimensions, the opening import, the balanced journals and their posting
service, and the trial balance, account ledger, line trace and subledger
reconciliation. It then tries to disprove the release gate:

- an opening of €1,000 cash and €600 inventory against €1,600 equity gives a
  trial balance of €1,600 on each side;
- a duplicate opening changes nothing;
- every line traces to its source.

The challenge is "a balanced journal is still wrong". A balanced entry to
the wrong control account must be refused. A correct source replayed under a
different event id must post its business effect once. A posting racing the
period lock must stop as the late writer. The journal and the subledger must
agree by source and by currency.

`tests/integration/erp-ledger-review.test.ts` runs the review through the
real usecases, route handlers and database triggers, with row-level security
live and with an API key holding every scope (`*`). Every organization is
synthetic:

| Name | Set-up |
| --- | --- |
| SOLO | EXPLICIT module policy, ERP only: no CRM, GRC or Audit |
| OTHER | a second organization's ERP workspace; its grant is withdrawn at the end |
| NOERP | flagged for ERP, but its organization holds no grant |

Each book opens in December 2025, which is a BGN period, and runs January to
March 2026 in EUR. So every per-currency check covers two currencies. Writes
straight into the database use the owning client, so the triggers are the
only guard. Two module mocks act as the production seams. The posting brake
rehearses recovery. An audit write that throws inside the posting's
transaction simulates a worker that dies before its commit.

## Checks

| Check | Result |
| --- | --- |
| Release gate: €1,600 on each side; a duplicate opening returns the first; every line traces to `OPENING/BALANCES` (P15.3a suite) | PASS |
| Wrong control account: by hand (receivable, inventory), by a source naming another subledger or none | PASS |
| Wrong control account written straight into the database, manual and misrouted source: the trigger refuses the posting | PASS |
| One source replayed eight times at once under three event ids: one journal, one source row, one open item | PASS |
| The same business key with other content: 409 `ERP_SOURCE_PAYLOAD_CHANGED` | PASS |
| A revised document posted beside its live earlier revision | PASS after fix 1 |
| An older revision arriving after a newer one | PASS after fix 1 |
| Postings racing a close: the close wins or waits; every loser is `ERP_PERIOD_CLOSED`; nothing posted after `closedAt` | PASS |
| Late writer after the close: by hand, by source, and an insert into the database | PASS |
| The closed period's trial balance equals what was posted before the close | PASS |
| Journal and subledgers agree by source and currency (BGN sale, EUR sale and its reversal, EUR bill), and every control line has its open item, as signed and in its currency | PASS |
| One-cent imbalance and sub-cent precision refused; in the database a cent off is never posted | PASS |
| Dimensions: required but missing, unknown, retired, or another dimension's code; in the database another book's or another dimension's value | PASS |
| A posted line or journal never changes (database) | PASS |
| Worker crash mid-posting (source and manual): nothing persists, the retry posts once, a replay returns it | PASS |
| Rebuilt from the raw lines, every account, currency and period equals the trial balance | PASS |
| ERP only: the four report routes and the journal list answer; CRM 404; GRC refused; shared search finds no ledger memo | PASS |
| A `*` API key reads the books and never drafts, posts, reverses or closes (403 `ERP_PERSON_REQUIRED`) | PASS after the P15.2b fix |
| No ERP, and another workspace: every report route 404; the usecase refuses `MODULE_NOT_GRANTED` | PASS |
| Stale permissions: a demoted member is refused at the next call and may still read | PASS |
| Revoked API key: 401. Withdrawn grant: ERP refused, the books kept | PASS |
| Recovery: posting paused by hand and by source; drafts and reports open; rebuild agrees; correction drafted while paused and posted after resume; the closed period's report and the source ledger unchanged | PASS |
| Boundaries: ERP code imports no CRM, writes no grant, calls no network, makes no video; one app | PASS |
| ERP jobs and exports | No ERP job, export or search source exists (`jobs: []`, `search: []` in the manifest), so there is nothing to disable |
| Legacy routes for regressions | PASS: the erp-, module-, tenant-purge and search integration suites, P14.H's review included |
| Journal entry, ledger and drill-through screens (P15.3b) | BLOCKED: not built in this phase; the API they need is in place |

## Findings

Each fix was mutation-checked. Each one was reverted alone, the review suite
was run, the named test failed, and the fix was restored.

1. **A revised source document was booked twice.** `postErpSourceEvent`
   keyed a posting on (source, document, id, revision, effect). So revision 2
   of an invoice posted as a second journal while revision 1 was still in
   the books, and the receivable doubled. A late revision 1 could also post
   after revision 2. Both journals were balanced, and both passed every
   trigger. Under the book lock, the posting service now reads the
   document's other revisions of the same effect:
   - an earlier revision that is not discarded and has no posted reversal
     refuses the new one with 409 `ERP_SOURCE_EARLIER_REVISION_LIVE`;
   - a later revision that is not discarded refuses the older one with 409
     `ERP_SOURCE_REVISION_SUPERSEDED`.

   Each refusal is audited and names the blocking journal. Mutation: dropping
   the check posts revision 2 ("resolved"). Dropping only the later-revision
   arm lets the late revision 2 post.
2. **Ledger writes accepted an API key** (P15.2b, before this review). P14.H's
   lesson applied to P15: a `*` key resolves to ADMIN's set, which holds
   `accounting_manage`. Drafting, posting, discarding, reversing, importing
   an opening and every account and dimension change now use
   `assertErpPerson`. The posting service stays on the plain check, because
   other ERP usecases call it as a job.

A third change makes the recovery rehearsal possible. `ERP_POSTING_ACTIVE`
(`src/lib/erp/posting-brake.ts`) is a source constant (P15.3a). Set to false,
it refuses new postings with 409 `ERP_POSTING_PAUSED`. Replays, drafts,
reversal drafts and every report go on.

Raising the branch coverage of P14's files to the 85% floor found three
defects in the master records, fixed here:

- A supplier's matching vendor was looked up by an exact spelling, so an
  accent or a doubled space hid it. The vendor names are now compared by the
  same name key ERP uses for its own records (`readErpVendorNames`).
- Two people writing one code, name or VAT number at once met the unique
  index and got a generic error. Every master-record write takes one
  advisory lock per workspace first, so the second is told who holds it.
- Unlinking or replacing a CRM mapping that had ended meanwhile reported and
  audited an act that did not happen. Both now read the row they changed.

## Residual risks

- The revision rule lives in the usecase, under the book's advisory lock.
  The database has no backstop, so a writer that bypasses the posting
  service could still book two live revisions. A trigger would need the
  reversal state of sibling journals. This is put to the owner.
- A reversal's lines are not checked against the original by the database
  (the usecase copies them). A raw write could post a "reversal" of other
  amounts.
- A document whose later revision was itself reversed still refuses an
  older revision. That is the safe default; re-issuing needs a new revision.
- There is no stored balance read model: every report sums the lines. So
  "rebuild" is a recomputation, and its cost grows with the books. A
  materialised balance would need its own rebuild check.
- The race test proves the invariant for whichever order the database
  chose. It does not force each order.
- Screens (P15.3b) are not built.

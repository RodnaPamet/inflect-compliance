# 2026-12-22 — ERP master records, books and issuer routing hardening review (Inflect Business P14.H)

**Commit:** see the pull request that adds this note.

## Design

P14.H checks P14.1 to P14.3 on their own: ERP master records, books and
fiscal periods, the НАП filing register and the issuer routing timeline. It
then tries to disprove the release gate:

- an ERP-only workspace can open books and preview a sale;
- the same approved source revision yields at most one document across the
  external and native issuers;
- a purged workspace keeps every statutory record for its retention period.

The challenge is "cutover permits two issuers". An event dated before the
cutover and replayed after it must keep its original issuer. A late
correction in a closed period must go to review. A direct sale must work
without CRM. Both authority revisions and every event id must be kept.

`tests/integration/erp-accounting-review.test.ts` runs the review through
the real usecases and route handlers, with row-level security live and with
an API key holding every scope (`*`). Every organization is synthetic and is
granted ERP:

| Name | Set-up |
| --- | --- |
| SOLO | EXPLICIT module policy, ERP only: no CRM, GRC or Audit |
| DUAL | ERP first, CRM granted part-way through the cutover |
| OTHER | a second workspace sending the same event ids |
| PURGE | soft-deleted 100 days ago, holding statutory ERP rows |
| RECENT | soft-deleted 10 days ago, inside the grace period |

The recovery rehearsal holds the routing brake through a module mock, the
same seam a rehearsal uses in production.

## Checks

| Check | Result |
| --- | --- |
| ERP only: import suppliers (replay answers 200), open a book, read books, preview a sale with nothing posted | PASS |
| ERP only: CRM routes 404, GRC routes refused, search returns no GRC record | PASS after fix 4 |
| A `*` API key cannot open a book, open a period or bind a source (403 `ERP_PERSON_REQUIRED`) | PASS after fix 1 |
| Cutover: an event before the cutoff, replayed eight times at once after it, keeps EXTERNAL and makes one row | PASS |
| Cutover: a late correction in a closed January is held `LATE_PRIOR_PERIOD` | PASS |
| Cutover: a direct sale binds NATIVE while CRM is not held | PASS |
| Cutover: CRM granted, quote replayed: same row, same issuer, `replayed: true` | PASS |
| Cutover: both authority revisions kept; the event id audited once | PASS |
| Historical totals: February's routed totals are unchanged by later revisions and routes | PASS |
| One revision never carries two external documents | PASS after fix 2 |
| A correction across the cutover waits for the earlier revision on the other issuer | PASS after fix 3 |
| Twelve binds racing the cutover each take the route in force at their day | PASS |
| Recovery: intake frozen, last effective issuer restored for an untouched period, in-flight sources reconciled, intake resumed | PASS |
| Two workspaces: the same event id binds independently in each | PASS |
| Stale permissions: a demoted member is refused at the next call | PASS |
| Withdrawn grant: ERP routes 404, statutory rows kept | PASS |
| Purge: past 90 days, statutory ERP rows kept, the supplier, memberships and keys gone, the tombstone kept | PASS |
| Purge: a workspace inside the grace period is not chosen | PASS |
| Purge: a posted journal and a payroll run | BLOCKED: neither model exists until a later phase |
| Boundaries: ERP code imports no CRM, writes no grant, calls no network, makes no video | PASS |

## Findings

Each fix was mutation-checked. Each one was reverted alone, the review suite
was run, the named test failed, and the fix was restored.

1. **A `*` API key could open books and periods and bind sources.** A `*`
   key resolves to ADMIN's set, which holds `accounting_manage`. The rule is
   that the accounting keys are a person's. `createErpBook`,
   `openErpFiscalPeriod` and `bindErpSource` used the plain key check, so a
   key passed. All three now use `assertErpPerson`. Mutation: reverting the
   bind or the book check fails the ERP-only test.
2. **A second external document was swallowed as a replay.** A replay of an
   ISSUED result with a different document reference answered as a success
   and kept the first. Now the replay must carry the same reference (or the
   same unresolved hold), and anything else is 409
   `ERP_EXTERNAL_RESULT_DIFFERS`. Mutation: dropping the reference
   comparison fails "one revision never carries two external documents".
3. **A correction across the cutover could be confirmed while the earlier
   revision was still open with the other issuer.** Both issuers then held
   one source. Confirming a `CROSSES_CUTOVER` hold is refused with 409
   `ERP_EARLIER_REVISION_IN_FLIGHT` (naming the earlier binding) until every
   earlier revision on the other issuer has settled. Mutation: skipping the
   check fails the crossing test.
4. **Shared search leaked GRC records in an EXPLICIT workspace.** Search
   already filtered hits by edition but not by module policy, so an ERP-only
   workspace was offered controls its routes refuse. Hits are now filtered
   by `explicitPolicyAdmitsTenantPath` when the organization is EXPLICIT.
   Mutation: removing the filter fails the ERP-only test.

A fifth change makes the recovery rehearsal possible. `ERP_ROUTING_INTAKE_ACTIVE`
(`src/lib/erp/routing-brake.ts`) is a source constant. Set to false, it
refuses new bindings with 409 `ERP_ROUTING_PAUSED` and writes nothing.
Reads, authority revisions, external results and reviews continue, so
in-flight sources can be reconciled before intake resumes. Mutation:
removing the check fails the recovery test.

## Residual risks

- A held EXTERNAL source that a reviewer CONFIRMS can never record its
  external document reference afterwards, because REVIEWED is final. This is
  a tracking gap, put to the owner.
- One reviewer may confirm a later revision on NATIVE after the earlier one
  was EXTERNAL_CONFIRMED. That is a deliberate correction document. A workspace
  may ask for a second approver; see
  `2026-12-22-erp-correction-approval.md`.
- Other Platform surfaces in EXPLICIT mode were not reviewed for GRC records:
  tasks linked to GRC entities, the calendar and the audit log.
- The purge of posted journals and payroll runs, production proof, and direct
  НАП submission stay blocked until their phases.

# 2026-12-24 — the invoice evidence chain finds quotes finance never received, and CRM is stopped and reopened

Completion package FC2 of the reasoning roadmap, from an audit of what F3, F5 and F6 asked for against what was
built. It follows `2026-12-18-crm-invoice-evidence-chain.md`, `2026-12-18-crm-evidence-reconcile.md` and
`2026-12-24-invoice-evidence-chain-hardening.md`. The figures and the verdict on each hardening case are in
`docs/reasoning/ROADMAP.md`, F3 to F6.

## Design

**Accepted quotes with no finance entry.** The chain began when finance took an entry, so a quote the customer accepted
and nobody offered to finance was nowhere. It has a second population now:

```
accepted, current revision · team account · deal not lost · no invoice intent
   ├─ its only sales order was cancelled ................ left out (somebody ended it)
   └─ acceptance recorded 14 or more days ago ........... ACCEPTED_NOT_OFFERED
         next step = the finance queue's own exclusion, asked now
           none ................. hand the quote to finance
           ORDER_REQUIRED ....... open a sales order
           ORDER_NOT_CONFIRMED .. record the customer's confirmation
           INTEGRITY ............ open the quote, its content no longer checks out
```

The exclusion explains a row and never hides one. `exclusionOf` (`invoice-intents.ts`) and `orderExclusionOf`
(`order-policy.ts`) are the functions the finance offer itself calls, so the sheet and the offer cannot disagree.

**The row.** Each gap names the customer, who issues the invoice, the last thing confirmed about it (an attempt's outcome,
a balance reading, a recorded fact, a reference attached or put to review) and one next step from a closed list. A quote
also says who has to act when the finance reviewer may not work the deal.

**The rehearsal.** `crm-stop-reopen-rehearsal.test.ts` is one scenario: readers under way, an answer already on a screen, a
queued job, an event not yet dispatched and an unknown attempt; CRM is switched off, then on again. In CI it runs on the
mocked Redis. With `REHEARSAL_REDIS_URL` it uses a live Redis, a BullMQ queue and a worker, and that is the run the
ROADMAP records.

**The offline snapshot check.** Two pure modules in `src/lib/audit-snapshot-offline/`, on made-up data only. They are not
tax, audit or accounting advice, and nothing in the product may import or name them.

## Files

| File | Role |
|---|---|
| `src/lib/crm/invoice-evidence-chain.ts` | The new gap, its clock and cap, next steps, last confirmed state |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts` | The accepted-quote reads, the issuer and state reads, the metric |
| `src/app-layer/usecases/crm/{invoice-intents,order-policy}.ts` | The queue's own exclusions, now shared |
| `src/lib/observability/metrics.ts` | `crm.evidence_chain.count` and `.duration`, by outcome alone |
| `EvidenceChainSheet.tsx`, `messages/{en,bg}.json` | The row, the steps, what is left out |
| `src/lib/audit-snapshot-offline/{validate,difference}.ts` | The offline check and the count difference |
| `tests/helpers/crm-{finance-workspace,evidence-chain-oracle}.ts` | A finance workspace; the oracle the tests compare with |
| `docs/reasoning/ROADMAP.md`, `CLAUDE.md` | F3 to F6 brought up to date |

## Decisions

- **The clock starts when the acceptance was recorded**, not on the day the customer is said to have accepted. That day is
  typed in, and one entered late would make a quote a gap the moment it was recorded. A change of order policy, or an order
  opened since, does not start the clock again (owner decision).
- **Four things are left out, and the sheet says each.** Lost deals and quotes whose only order was cancelled were ended by
  somebody. A private account is its owner's, and finance may not see it. Queued and held entries reached finance, and the
  queue is their record.
- **"Nothing to assess" says what was counted.** Both populations can be empty while accepted quotes wait in the finance
  queue. So that answer claims only that nothing was handed off or issued and that no quote belonging on the list is
  missing, and it carries the same sentence about what is not listed as the other answers.
- **At most 200 accepted quotes, and a cut is PARTIAL.** Each is re-priced over its lines, like an entry under way. A cut
  there can only leave out quotes of the same kind, so every other gap is still whole.
- **Overdue follow-ups stay in the sales report.** `overdue_tasks` (Business P11) already counts them, with its own list. A
  second list on this sheet could disagree with it.
- **Two released snapshot revisions are refused, not settled by taking the newer.** Which one was meant is a person's to
  say. Two accepted revisions of one document are refused for the same reason.
- **A count nobody made is UNKNOWN, and totals are absent, not zero, when nothing was counted.**
- **Checked against ERP's issued-invoice answer (#6779).** An invoice ERP issued is linked like any other and reads "ERP" as
  its issuer. On a queued entry, one with other figures holds it, which the queue shows and the chain leaves out. On an
  entry already handed off or linked it waits in review, whatever its figures, and the chain lists it (`IN_REVIEW_OPEN`).

- **The sheet's introduction is one sentence.** It listed every kind of gap, and the sheet keeps its header in view, so at
  360 px it covered half the screen. The groups below name each kind.

## Found, not changed

- **An invoice could be billed twice across two issuers.** If a connection's attempt is under way when ERP issues the same
  sale, CRM writes an audit row (`CRM_INVOICE_ERP_ISSUED_NOT_APPLIED`) and nothing else. If that attempt then made no
  invoice, the sheet says to issue again. The person would have to know ERP already did. It predates this change.
- **Sellers see an invoice's unpaid and settled amounts.** The roadmap's criterion said no payment detail. A test already
  pins what they see. Whether to keep it is the owner's decision.
- **A built-in Editor holds the ledger and evidence view keys.** In a workspace that also has ERP or compliance, a seller
  with that role sees both. A custom role with CRM keys alone does not.
- **Work stopped with a module is not replayed.** After CRM returns, the paused job's event stays published and unconsumed,
  and shows as stale after an hour. Somebody repeats that work by hand.

## Risk and rollback

STANDARD: no schema, permission, session or audit change, and nothing here writes. The response gains fields, a code and a
second population. Its one reader ships with it, and a page left open across the deploy keeps its earlier answer until it is
reloaded. The new reads are bounded and take the same number of statements at any size. The risk is a wrong claim: a quote
listed that finance does have, or one missed. The oracle and the seeded shadow runs compare every row, with no mismatch. To
undo it, revert the commit. The offline modules can be deleted with their two test files.

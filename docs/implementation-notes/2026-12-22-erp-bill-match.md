# 2026-12-22 — ERP supplier bills matched to their orders and receipts (Inflect Business P25.3b)

**Commit:** see the pull request that adds this note.

## Design

A person who buys says which lines of a purchase order an approved supplier
bill asks for. The usecase reads what was ordered, received and billed before,
and a pure function decides what the difference means:

```
proposeErpBillMatch ──▶ planBillMatch ──▶ MATCHED            no difference
 (purchasing)                         ├─▶ WITHIN_TOLERANCE   inside every tolerance
                                      └─▶ BLOCKED            + one review task
decideErpBillMatch  ──▶ BLOCKED / DISPUTED  ─ACCEPT─▶ ACCEPTED   (approve, not the proposer)
 (approve)              any but DISPUTED    ─DISPUTE▶ DISPUTED
postErpSupplierBill ──▶ 409 ERP_BILL_MATCH_HOLDS while BLOCKED or DISPUTED
```

Three questions are asked, each with its own tolerance from the workspace's
purchasing policy (all zero where it has none). The match keeps the tolerances
it was judged under.

| Flag | Asked per | Holds when |
| --- | --- | --- |
| `QUANTITY` | order line | this bill and every other matched bill together ask for more than was received and kept |
| `PRICE` | order line | the line's amount differs from its quantity at the ordered price, either way |
| `AMOUNT` | bill | the bill's net differs from what its order lines come to (freight, a rounding), either way |

A new match for the same bill replaces the one in force; the old one stays,
with its figures. A bill nobody matched posts as it did before. A match writes
no stock, no cost and no journal.

Locks are taken in one order: the command id, the bill's book (the lock its
posting takes), then the order's row (the lock its deliveries take).

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223190000_erp_bill_match/` | The two tables, their triggers, and the triggers that hold a posting |
| `src/lib/erp/bill-match.ts` | The three questions, the codes and the allowed decisions, pure |
| `src/app-layer/usecases/erp/bill-matches.ts` | Proposing, deciding and reading |
| `src/app-layer/usecases/erp/document-posting.ts` | The posting's own refusal, under the book's lock |
| `src/app/api/t/[tenantSlug]/erp/purchasing/bill-matches/` | Four operations over three routes |

## Decisions

- **The posting is held in two places in the database.** Posting writes the
  journal first and stamps the bill after, each in its own transaction. A
  trigger on the stamp alone would leave a journal for a held bill, so the
  journal's source event is refused too.
- **A dispute ends only when a second person accepts.** Matching the bill again
  after a dispute carries `PRIOR_DISPUTE` and is blocked, however well the new
  figures agree. Otherwise the proposer could lift a dispute by writing a match.
- **An accepted match is disputed before it is replaced**, so a decision is
  never dropped by a new proposal.
- **The proposer may dispute their own match, and never accept one.** A dispute
  only holds a bill back.
- **The database recomputes the figures.** Each line's ordered, received and
  already billed quantities and its expected amount are checked against the
  tables when it is written, so one delivery cannot be billed twice by a match
  that says otherwise.
- **The lines have their own table, not a JSON column.** What other bills ask
  for is a sum over an index, and the triggers check each line.
- **A match is about one order.** A bill for two orders is matched to one of
  them and flagged `AMOUNT` for the rest, which a second person accepts.
- **The VAT rate is not compared.** Every comparison is without VAT. The bill's
  tax is what its document states, and its approver confirmed it in P16.
- **Goods sent back after a match do not change it.** It says what was true when
  it was judged. A person who wants the new figures matches the bill again, or
  disputes the match, before the bill is posted.
- **A bill that was never matched is not refused.** It may be rent, and nothing
  on a bill says it should have an order. Requiring a match is a policy nobody
  asked for yet.

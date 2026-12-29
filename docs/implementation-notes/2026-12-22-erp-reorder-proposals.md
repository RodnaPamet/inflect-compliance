# 2026-12-22 — ERP reorder rules and proposals (Inflect Business P25.1c)

**Commit:** see the pull request that adds this note.

## Design

A rule says when one item of one warehouse is bought again, from whom and how
much. A person asks a warehouse what it is running low on, and each such item
gets one open proposal and its buyer one task. Nothing is ordered by itself.

```
rule + figures --ask--> OPEN --order--> ORDERED (names its DRAFT order)
                          \--dismiss-> DISMISSED (a listed reason)
```

- **The figures.** Available is on hand less reserved, in storage bins, without
  expired lots. Inbound is what the current lines of APPROVED
  and PARTIALLY_RECEIVED orders to that warehouse will still bring: ordered,
  less received, plus returned, each line never below zero. One SQL statement
  reads both, with the rule and the supplier's terms, so they are one moment's.
- **The rule.** An item is suggested when available plus inbound is at or below
  the reorder point. The quantity is the rule's, converted to the supplier's
  purchase unit, raised to its smallest order and rounded up to what that unit
  can express. The arithmetic is exact, in `src/lib/erp/reorder.ts`.
- **Asking.** It takes the stock lock for the warehouse, so a freeze or a
  hand-back waits for it, and a partial unique index keeps one OPEN proposal per
  warehouse and item. The figures are stored with the proposal and never change.
- **Ordering.** One transaction locks the proposal, reads the figures again,
  drafts the order through `draftErpPurchaseOrderInTx` and records the order on
  the proposal. The order is an ordinary DRAFT and needs its normal approval.
- **Refused figures.** A warehouse whose stock another system writes, a frozen
  one and an archived one are refused by name, by the usecase and by a trigger.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261223184000_erp_reorder/` | Tables, the partial unique, CHECKs, two guard triggers, row policies |
| `prisma/schema/erp-purchasing.prisma`, `enums.prisma` | `ErpReorderRule`, `ErpReorderProposal`, `ErpReorderProposalStatus` |
| `src/lib/erp/reorder.ts` | Pure rules: the need and the quantity |
| `src/app-layer/usecases/erp/reorder-rules.ts`, `reorder-proposals.ts` | The commands and reads |
| `src/app-layer/usecases/erp/purchase-orders.ts` | Drafting an order split out so a proposal can do it in its own transaction |
| `src/app/api/t/[tenantSlug]/erp/purchasing/reorder-{rules,proposals}/` | The routes |

## Decisions

- **Only purchase orders count as inbound.** Goods on their way between two
  warehouses are not counted, because transfers through transit do not exist on
  this base. Until they are added here, a warehouse waiting for a transfer may
  get a proposal somebody dismisses.
- **An order nobody approved is not inbound, but one made from a proposal holds
  the item back.** Counting a draft would let a forgotten one hide a shortage.
  Not looking at it at all would suggest the same goods again the moment the
  first proposal was ordered. So an item whose last proposal became an order
  still waiting for approval is reported as `ORDER_PENDING`, naming the order. A
  draft written by hand is not looked at; the buyer dismisses with
  `ORDERED_ELSEWHERE`.
- **The quantity is not raised to cover the shortage.** The rule states how much
  to buy. A shortage larger than that is a rule to change, not a figure to guess.
- **Ordering recomputes and refuses rather than adjusts.** A need that is gone
  is `ERP_REORDER_NEED_GONE`; a rule or terms that now give another quantity are
  `ERP_REORDER_SUGGESTION_CHANGED`; an item that cannot be bought now is
  `ERP_REORDER_NOT_ORDERABLE`. Each is a 409 with the figures as they are, and
  writes nothing. A person never orders a number they did not see.
- **An item that cannot be bought is named, not dropped.** Asking answers the
  open proposals and what was skipped with a code (no terms, no conversion, an
  archived supplier or item, an order pending, a quantity too large).
- **Asking has no command id.** Repeating it finds the open proposals. It makes
  at most 50 new ones and says `more` when others wait, so one request never
  holds the stock lock for a whole catalogue.
- **The order's own command id is `#reorder-proposal:<id>`.** The unique on an
  order's command id is a second guard against two orders for one proposal. No
  caller can use an id beginning with `#`, so nobody can take that id first.
- **Proposals are purged with the workspace; the order they became is kept.**
  The proposal is how a suggestion was made, not a statutory record.

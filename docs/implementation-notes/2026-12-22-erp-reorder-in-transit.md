# 2026-12-22 — ERP reorder counts goods in transit (Inflect Business P25.1c follow-up)

**Commit:** see the pull request that adds this note.

## Design

P25.1c counted only purchase orders as on their way, because transfers did not
exist on its base. They do since P25.2b, so a warehouse waiting for a transfer
was told to buy what was already in a van.

On its way to a warehouse is now the sum of two figures, read in the one
statement that also reads what is available:

- **From suppliers:** as before, what the current lines of approved and partly
  received orders to that warehouse will still bring.
- **From other warehouses:** what is `sent` less `received` on the lines of open
  transfers INTO that warehouse, less units reported missing and not found yet,
  and without lots past their last good day.

An item is running low when available plus both is at or below its reorder
point. Asking, ordering and the current figures of an open proposal all read
the same statement, so an order is also refused (`ERP_REORDER_NEED_GONE`) when
a transfer has covered the need since the proposal was made.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/erp/reorder-proposals.ts` | The `transit` part of the figures; `inTransit` in the current figures and in the audit row |
| `src/lib/erp/reorder.ts`, `prisma/schema/erp-purchasing.prisma` | What `inbound` means, in words |

## Decisions

- **No column was added.** `inboundQuantity` on a proposal is the whole of what
  was on its way, which is what the CHECK on the row adds to the available
  figure. Its split is in the proposal's audit row (`inTransit`), and the
  current figures give it live. Proposals written before this change counted
  purchase orders only.
- **Units reported missing are not on their way.** No receipt may take them
  while the report is open, and nobody knows whether they exist. Counting them
  would hide a shortage until somebody writes them off. When they are found
  they arrive, and are available.
- **Expired lots in transit do not count,** as expired stock on the shelf does
  not.
- **Only goods on their way IN count.** What a warehouse has sent has already
  left its balance, so its own need rises by itself.

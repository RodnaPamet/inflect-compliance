# 2026-12-22 — Four enum values ahead of ERP stock and purchasing

**Commit:** `feat(erp): database values for ERP's task links and stock provider, ahead of their writers (Inflect Business P25)`

## Design

Phase P25 (stock and purchases) adds values to two enums that already exist:

- `TaskLinkEntityType` gains `PURCHASE_ORDER`, `STOCK_EXCEPTION` and
  `REORDER_PROPOSAL`, the records ERP's tasks hang on in the one task engine.
- `CrmStockProvider` gains `ERP_INVENTORY`, CRM's read-only view of ERP stock.

A Prisma client that meets an enum value it was not generated with fails the
whole read. During a rolling deploy the old containers would therefore lose
every task or stock connection read that returned such a row. So the values
ship here, a deploy before the code that writes them. Nothing in this change
writes one, offers one or shows one.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/enums.prisma`, two migrations | the four values |
| `src/lib/crm/stock/contract.ts`, `resolve.ts` | a connection to ERP's inventory reads as unavailable |
| `src/app-layer/usecases/task.ts` | the comment naming whose link types are refused |
| `tests/unit/module-task-link-types.test.ts` | every link type is generic or a module's own |
| `tests/unit/crm/stock-adapter.test.ts` | the provider list against the database, and the unavailable adapter |

## Decisions

- **`CRM_STOCK_PROVIDERS` stays `['SYNTHETIC']`.** It is what a person may
  choose, so a connection cannot be created with the new value.
- **The adapter answers UNAVAILABLE, not an empty list.** The build after this
  one may write a connection that this build then reads. An empty answer would
  read as "no stock".
- **No generic path accepts the new link types.** The route's schema and the
  usecase are both allowlists, so the refusal needed no code. The new test
  requires each value to be classified.
- **Enum values are not removed on rollback.** PostgreSQL cannot drop one, and
  an unused value does nothing.

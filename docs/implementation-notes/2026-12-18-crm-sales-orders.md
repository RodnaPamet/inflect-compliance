# 2026-12-18 — CRM sales orders and order policy (Inflect Business P10.1a)

**Commit:** see the pull request for P10.1a.

## Design

```
accepted revision (P06.2)
  ├─ DIRECT path:  finance offer { revisionIds } ──────────────┐
  └─ ORDER path:   createCrmSalesOrder ─► DRAFT                 │
                     confirmCrmSalesOrder ─► CONFIRMED          │
                     finance offer { orderIds } ────────────────┤
                                                                ▼
                                    ONE CrmInvoiceIntent per revision (P06.3b)

CrmOrderSettings.orderPolicy (DIRECT | ORDER_REQUIRED)
  read by orderExclusionInTx (usecase) and crm_invoice_intent_order_guard (trigger):
    a live order that is a DRAFT            → ORDER_NOT_CONFIRMED
    no live order, policy ORDER_REQUIRED    → ORDER_REQUIRED
    no live order, a cancelled one          → ORDER_CANCELLED
```

An order is the revision a customer orders. It copies the revision's
figures and every line when it is opened and is frozen from then on; only
its status, the confirmation and the cancellation move. Its status is its
own and moves apart from the invoice intent's: P10.2 moves it to partially
fulfilled and fulfilled from the stock provider's deliveries.

Every order write and every intent write for the same revision take one
lock, `crm-invoice-intent:<tenant>:<revision>`, so an offer and a
cancellation of the same revision never both win.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-orders.prisma`, `enums.prisma`, `auth.prisma`, `crm.prisma` | The settings, orders, lines and order history; the policy, status and event enums; three timeline kinds |
| `prisma/migrations/20261219100000_crm_order_kinds/` | The new enum values, in their own migration |
| `prisma/migrations/20261219100100_crm_sales_orders/` | Tables, CHECKs, the live-order partial unique, the order, line and event triggers, the intent's order guard, RLS, no DELETE for `app_user` |
| `src/app-layer/usecases/crm/order-policy.ts` | The policy and the order exclusions, read by both the orders and the finance offer |
| `src/app-layer/usecases/crm/orders.ts` | Open, confirm, cancel, read, list; the policy's read and change |
| `src/app-layer/usecases/crm/invoice-intents.ts` | The offer takes `orderIds`; order exclusions; the order on an intent's detail and the quote's finance view |
| `src/app-layer/schemas/crm/order.schemas.ts`, `invoice-intent.schemas.ts` | Strict bodies |
| `src/app/api/t/[tenantSlug]/crm/orders/**`, `admin/crm/order-settings/route.ts` | The routes |
| `src/lib/crm/order-brake.ts` | `CRM_ORDER_CREATION_ACTIVE`, the brake on new orders |
| `tests/integration/crm-orders.test.ts` | Opening, confirming, cancelling, both finance paths, the policy, access, isolation, the database's refusals |
| `tests/unit/crm/orders.test.ts` | Vocabularies against the enums and CHECKs, the helpers, the routes |

## Decisions

- **An order links to its intent through the revision**, not a column of
  its own. The intent is keyed by revision already (one per revision), so
  "both paths resolve to one invoice instruction" holds by the same unique,
  and a revision offered directly keeps its intent when an order is opened
  later.
- **Cancelling is refused once finance has the revision.** Finance holds
  its entry instead (P06.3b). Cancelling under an intent would leave an
  instruction for an order nobody wants, with nothing to tell finance.
- **A cancelled order is not bypassed by a direct offer.** In DIRECT mode a
  revision whose only order was cancelled is excluded (`ORDER_CANCELLED`):
  the customer said no, and a seller opens a new order if they order after
  all.
- **The policy change asks for the open orders reviewed.** The plan's
  rollback says to review open orders before changing the policy, so the
  write names the count the person saw and is refused when it moved; it is a
  person's act, never a key's.
- **An order needs a TEAM account**, because fulfilment (P10.2) and the
  warehouse role (P10.3) must see it, and a private account is its owner's
  alone.
- **The confirmation time is stated, bounded both ways.** Not more than five
  minutes ahead of the server's clock, and not before the revision was
  written: an order confirmed before its quote existed is a typing error.
- **The brake stops new orders only.** Confirmations and cancellations of
  existing orders continue, as the plan's rollback asks.

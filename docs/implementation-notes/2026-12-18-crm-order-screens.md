# 2026-12-18 — CRM order screens (Inflect Business P10.1b)

**Commit:** see the pull request for P10.1b.

## Design

```
seller  ─► /crm/quotes/<id>        finance card: policy text, then
             the revision's order  (status + link to /crm/orders?order=<id>)
             or "Open sales order" (finance.orderOpen.allowed)
             or the refusal        (finance.orderOpen.refusal, NOT_ACCEPTED silent)
             → POST crm/orders     (create key kept across a retry of the same input)

seller  ─► /crm/orders             one list path per status filter
             sheet ?order=<id>:    confirm / cancel / hand to finance by `can`
                                   each names the version on screen

finance ─► /crm/finance            the intent's sheet names its sales order

manager ─► /admin/crm/order-settings   (admin.view + crm.team_manage)
             policy radio + "I reviewed the open orders (n)"
             PUT names version + reviewedOpenOrders; either 409 re-reads
```

The pages read the P10.1a API and decide nothing the server does not.
The quote page's offer to open an order is `finance.orderOpen`, computed in
`quoteFinanceViewInTx` from the same rules `createCrmSalesOrder` applies
(order already open, revision not accepted or not verified, private
account, lost deal, a deal the caller may not work, the brake).

## Files

| File | Role |
| --- | --- |
| `crm/orders/page.tsx`, `OrdersClient.tsx`, `filter-defs.ts` | The order list and its status filter |
| `crm/orders/OrderSheet.tsx` | One order, its lines, finance place and history |
| `crm/orders/ConfirmOrderModal.tsx`, `CancelOrderModal.tsx` | The two commands |
| `crm/orders/OpenOrderModal.tsx` | Open an order from the quote's page |
| `crm/orders/order-ui.ts` | Pure list paths and command bodies |
| `crm/quotes/[quoteId]/QuoteOfferPanel.tsx`, `QuoteClient.tsx` | The quote's order block |
| `crm/finance/IntentSheet.tsx` | The intent's sales order |
| `admin/crm/order-settings/*` | The order policy page and its pure body |
| `usecases/crm/invoice-intents.ts` | `orderOpen` on the quote's finance view |
| `usecases/crm/orders.ts` | The order view gains `dealTitle` and `accountName` |

## Decisions

- The open-order dialog keeps its create key while the input is the same
  and mints a new one when it changed: a retry after a lost answer replays
  the first order, and a different input is never refused as a reused key.
- `NOT_ACCEPTED` is not said on the quote page: the finance card only shows
  for an accepted revision or one already with finance, and saying a draft
  "cannot be ordered" there would be noise.
- The admin page keeps its own pure module (`order-settings-ui.ts`): route
  surfaces never import each other, so the admin page does not reach into
  `crm/orders`.
- A policy save that the server refuses because the version or the open
  orders moved drops the choice and the review, and shows the settings as
  they are now: the person decides again on what is shown.

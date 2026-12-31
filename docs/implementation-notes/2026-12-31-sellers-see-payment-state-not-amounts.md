# 2026-12-31 — Sellers see whether an invoice is paid, never how much

**Commit:** `feat(crm): show sellers an invoice's payment state and no amount`

## Design

Owner decision, 31 December 2026. A seller who sees a deal reads whether its issued invoice is
paid, partly paid or unpaid, when that was read, and whether the reading is stale. What is
unpaid and what is settled is for finance: a person holding `crm.finance_review`
(`isCrmFinanceReviewer`). An API key is never finance, an agent's key included. An agent run on a
finance reviewer's own authority reads what they read.

Two places turn balance readings into something a person sees, and both take the amounts away
with the same function, `withoutAmounts`, before anything is built on the result:

- `invoiceStatusInTx`, behind the intent's detail and the quote page;
- `judgeInvoices`, behind the sales report's outstanding invoices, its records, its export, and
  the agent tools and API keys that read them.

A withheld amount is null, and the answer says why (`amounts: 'FINANCE_ONLY'`). It is never 0.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/invoice-status.ts` | `withoutAmounts`, `CrmInvoiceAmounts` |
| `src/app-layer/usecases/crm/invoice-status-view.ts` | The invoice's standing, by reader |
| `src/app-layer/usecases/crm/sales-metrics.ts` | The report, its records and its export |
| `src/app-layer/usecases/crm/invoice-intents.ts` | The payment state on the quote's finance card |
| `src/lib/crm/sales-metrics.ts` | The dictionary's `amounts` field, version 2 |
| `tests/integration/crm-evidence-chain-side-doors.test.ts` | Every seller path, swept for an amount |

## Decisions

- **The gross stays.** It is the accepted quote's own total, which the seller wrote.
- **The quote page is new for sellers.** The finance queue is finance's, so without it nothing a
  seller opens would have shown the state.
- **The sales report counts by state.** A total over withheld amounts would be a figure nobody
  can check, and a 0 would be false.
- **The assistant no longer offers a seller "How much do customers still owe us?".** Asked
  anyway, its tool answers with counts and `FINANCE_ONLY`.
- **The audit trail is unchanged.** Rows about a balance reading carry the amounts. Only readers
  of the audit log see them, and a seller is not one.
- **ERP's own books are not changed.** `erp_accounting.view` opens the receivables, and the
  built-in Editor and Reader hold it. So in a workspace that also has ERP, such a person can
  read what a customer owes there. Whether that should change is for the owner to say.

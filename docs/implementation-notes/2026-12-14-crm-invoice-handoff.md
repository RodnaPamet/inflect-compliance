# 2026-12-14 — CRM's handoff to external books (Inflect Business P07.1a)

**Commit:** `<sha> feat(crm): hand accepted quotes to finance's books, one instruction each (P07.1a)`

## Design

P06.3b queued every accepted quote revision for finance as a
`CrmInvoiceIntent`. P07.1a gives finance two acts on that queue, and nothing
more. No invoice is issued, nothing is sent, nothing posts to a ledger, and
no provider is called.

```
QUEUED ──handoff (H-000N, MANUAL)──▶ HANDED_OFF ──reference──▶ LINKED
  ▲ │                                     │                     │
  │ hold/release (P06.3b)                 └──conflicting ref──▶ IN_REVIEW
  HELD                                                ▲            │
                                                      └─confirm/dismiss─┘
```

1. **Handoff.** Finance previews 1 to 100 intent ids. Each id comes back
   INCLUDED, or EXCLUDED with a closed code. Committing writes a numbered
   batch with one row per id, moves every included intent to HANDED_OFF, and
   fixes its issuer as `MANUAL`. The batch downloads as a CSV with one row
   per quote line, which finance types into its own books.
2. **Reference.** Once the invoice exists in those books, finance attaches
   its issuer and number to the intent by hand. A reference that conflicts
   with one already recorded waits IN_REVIEW. It never replaces the earlier
   one until finance decides.

The intent stays the one model (CRM.md's InvoiceIntent). The batch, its rows
and the reference are children of it, not a parallel queue.

## Files

| File | Role |
|---|---|
| `prisma/migrations/20261214050000_crm_invoice_handoff_kinds` | The new enum values, in their own migration: a value cannot be used in the transaction that adds it |
| `prisma/migrations/20261214050100_crm_invoice_handoff` | Tables, CHECKs, partial uniques, triggers, grants, RLS |
| `prisma/schema/crm.prisma`, `enums.prisma` | `CrmInvoiceHandoffBatch`, `CrmInvoiceHandoffRow`, `CrmInvoiceLink`; intent `orderReference`, `issuer`, `issuerLockedAt` |
| `src/app-layer/usecases/crm/invoice-handoffs.ts` | Preview, commit, list, read, CSV download |
| `src/app-layer/usecases/crm/invoice-links.ts` | Record a reference, decide a review |
| `src/lib/crm/invoice-reference.ts` | Folding keys for an issuer name and an invoice number; one-line text |
| `src/app/api/t/[tenantSlug]/crm/finance/handoffs/…` | Seven routes, each a literal `requirePermission('crm.finance_review', …)` |
| `src/app-layer/usecases/crm/invoice-intents.ts` | The detail carries the handoff and the references, and `can.recordReference` / `can.decideReview` |

## Decisions

- **The issuer is fixed at the handoff, in the database.** A CHECK requires
  an issuer exactly when the intent has left QUEUED/HELD. A trigger refuses
  any change to an issuer once set (`CRM_INVOICE_INTENT_ISSUER_LOCKED`). The
  pack says an instruction stays with its original issuer and only new
  intents may later use native ERP. So a later route switch must start from
  a new intent, never re-point this one.
- **A reference only on HANDED_OFF or LINKED.** An earlier draft allowed one
  on a QUEUED intent. Dismissing its review would then have returned the
  intent to QUEUED, ready for a second handoff to the same invoice. Requiring
  the handoff first closes that path, and the link trigger checks the same
  rule (`CRM_INVOICE_LINK_INTENT`).
- **An intent is in at most one handoff.** A partial unique index allows one
  INCLUDED row per intent. Two finance reviewers committing at once also
  serialise on the workspace's advisory lock, which the commit takes before
  it reads; the loser plans again and gets 409 `CRM_INVOICE_HANDOFF_EMPTY`
  with its exclusions. A replay of the same command returns the first
  batch.
- **A conflicting reference waits; it never replaces.** A different number
  on a linked intent, or a number already effective on another intent,
  is recorded IN_REVIEW. Confirming supersedes the earlier reference first,
  so the partial unique (one EFFECTIVE per intent, and per issuer and number
  in the workspace) holds at every step. A number the same issuer already
  holds on another intent cannot be confirmed (409
  `CRM_INVOICE_REFERENCE_TAKEN`): one invoice cannot pay two quotes. Another
  issuer's equal number can, with reason `DISTINCT_INVOICES`.
- **Folding, not equality, decides "the same reference".** Issuer names
  compare by NFKC, lower case, letters and digits only. Numbers compare by
  NFKC, upper case, with separators removed, and an all-digit number without
  leading zeros. So `0000-001234` and `1234` are the same invoice, and
  re-entering it is `UNCHANGED` with no write. The stored text is what
  finance typed.
- **Recording takes a lock per number before the intent's row lock.** Two
  intents given the same number at once then serialise. The first links;
  the second sees the effective reference and waits IN_REVIEW, so no unique
  violation reaches the caller.
- **Written once.** A batch and its rows take no UPDATE or DELETE (trigger,
  and REVOKE for `app_user`). A reference's text, issuer and source time
  never change; only its state and the decision's stamps move, once. The
  batch's instruction count is checked at commit by a deferred constraint
  trigger, so a batch cannot claim rows it does not have.
- **The download re-checks what was accepted.** Each revision is re-priced
  and its content hash compared before a row is written. A revision that no
  longer checks out refuses the whole file (409
  `CRM_INVOICE_HANDOFF_ALTERED`), naming its position. Cells go through
  `toCsv`, so a formula in an order reference is neutralised. A non-English
  file carries a byte-order mark, as the other exports do.
- **The note stays out of the trail.** The usecases' own audit rows name
  the batch, the intent and the link by id, with codes and statuses. The
  link's note is encrypted, so the Prisma audit extension lists it as
  written without its value. The extension's create row for a link still
  records the issuer and the number, as it does any plaintext column: they
  name a company's invoice, not a person.
- **Finance is a person.** `crm.finance_review` is never an API-key scope.
  The policy refuses a key or a context with no user
  (`CRM_FINANCE_NEEDS_A_PERSON`) after the module gate, so a workspace
  without CRM still answers 404.

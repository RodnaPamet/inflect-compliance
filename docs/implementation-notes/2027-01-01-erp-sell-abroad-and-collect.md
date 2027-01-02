# 2027-01-01 — Full invoices, services sold abroad, collection and mandates in ERP (P31)

**Commit:** see the pull request that adds this note.

## Design

```
customer + line ──► classification ──► ground, box, VIES row ──► invoice (bg PDF, its own currency + euro)
                     │ goods, private person abroad, cash, card: refused by name
VIES answer or named proof ─┘
posted invoice ──► open item (euro) ──► aging ──► interest for the delay (shown only)
                                            └──► reminder text ──a person reads it──► test box
approved VAT / corporate tax return ──► amount to pay with НАП's payment code ──second person──► treasury
НАП mandate (service, credential kind, last day) ──► asked at every hand-off
```

- **The issue term is a dated rule.** Five days, and ten for an invoice from
  2028-07-01; a note keeps five. The IBAN becomes a required field the same day.
- **Lifted case by case.** `src/lib/erp/pricing.ts` names why a sale is refused:
  `GOODS_ABROAD`, `BUYER_NOT_A_BUSINESS`, and cash or card by its channel. The
  refusal stands before a number is used.
- **An EU number VIES does not confirm never reaches box 17 by itself.** The
  document waits until VIES says yes or a person names where other proof is kept.
- **Currency.** The invoice is stored and printed in its own currency with the
  rate and with base and VAT in euro. The books, the VAT records and the open
  item are in euro; the receivable and its reminder also name the invoice's sum.
- **Late interest is information.** Each half-year's own ECB rate plus eight
  points, over 360, and EUR 40. Never posted, never invoiced.
- **A reminder goes only as read.** The send names the hash of the text a person
  ticked; what changed since is withdrawn.
- **Paying and filing stay apart.** A return prepares an amount for somebody else
  to approve; neither says anything of the other.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/{pricing,late-interest,reminder-text,nap-payments,nap-credential}.ts` | The rules, pure |
| `src/app-layer/usecases/erp/{collection,due-reminders,late-interest-rates,nap-payment-offers}.ts` | Aging, reminders, rates, what returns leave to pay |
| `prisma/migrations/20270413100000_…` | The currency, the rates, the read reminders, the payment code, the credential kind |
| `src/app/t/[tenantSlug]/(app)/erp/{receivables,mandates}` | The two new pages |
| `tests/integration/erp-{sell-abroad,collection,nap-payments-and-mandates,sell-and-collect-review}.test.ts` | The phase's checks against a real database |

## Decisions

- **No rate, no figure.** A half-year without a rate gives no interest. The
  previous one is never carried on.
- **The day of payment counts as a day of delay**, and delay before 2026 is not
  worked out. Both are questions for the accountant.
- **НАП's bank accounts are not stored.** The screen links to НАП's page and says
  to copy the account on the day of payment.
- **The credential's kind is recorded and nothing of the credential.** A personal
  code is refused for VAT, VIES, the annual return and SAF-T.
- **A correction's receipt may be recorded after the mandate lapsed**, because it
  writes down something that already happened. Handing a file over may not.
- **No separate protocol for a cancelled invoice** until the accountant says what
  it must hold.
- **Limits.** Goods, private persons, cash and cards; a payment received in
  another currency and its exchange difference; the registration under чл. 97а;
  a book with more than 2,000 customer documents, settled ones included, shows
  no receivables and says why.
- **No accountant has reviewed any of these rules.** The release gate (one printed
  example of each document accepted, and one month compared with the accountant's
  program) stays blocked on that.

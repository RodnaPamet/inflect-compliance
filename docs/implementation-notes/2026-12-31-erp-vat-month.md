# 2026-12-31 — A Bulgarian VAT month in ERP: the 2027 rules, invoice layout and self-charge protocols

**Commit:** see the pull request that adds this note.

## Design

Before this, ERP could prepare a VAT return only for 2026 and only from
documents written without the details an invoice must carry. A company could
not send the invoice ERP numbered, and a service bought from abroad had no
paper behind the tax charged on it. This closes the gap up to the files a
person uploads to НАП. Nothing is sent, as before.

```
invoice (lines: quantity, unit, price, discount, ground at 0%)
   │ priced by pricing.ts, printed as one PDF (bg / en)
   ▼
sales document ──────────────┐
supplier bill (euro rate) ───┤ suggestion → a person's classification
   └─ self-charge protocol ──┘
                             ▼
         BG-VAT/2027.1 → two registers, return, VIES → package → files
```

- **The 2027 ruleset is its own version** (`BG-VAT/2027.1`, January to
  December 2027). ДВ 110/2026 and 116/2026 leave the codes, the four files and
  the 14th as they were; the threshold becomes 60,000 euro. The 2026 ruleset's
  hash is unchanged, so its packages and reviews stand. What the published text
  leaves open is listed in the ruleset's `openQuestions`, and a package still
  needs an accountant's approving review of the exact hash.
- **A sales document has two layouts.** `artifactRevision` 1 is every document
  issued before; 2 carries quantity, unit, unit price, discount and the ground
  for a 0% line, inside the frozen content and its hash. A document is always
  printed in the layout it was issued in.
- **The protocol under чл. 117 is a record of its own**
  (`ErpSelfChargeProtocol`): numbered from its own series, one live per bill,
  frozen by trigger, voided and never deleted. Both registers take its number
  and day from it.
- **The euro rate belongs to the bill.** A bill in a currency other than euro
  or lev is approved only with a rate and its day, and posting, the protocol
  and the return all use that one.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/pricing.ts`, `ground-text.ts`, `protocols.ts` | Line prices, VAT and grounds; client-safe, shared by the server and the forms |
| `src/lib/erp/documents/*` | Invoice, note and protocol PDFs |
| `src/lib/erp/vat/ruleset.ts` | `BG_VAT_RULESET_2027` |
| `src/lib/erp/starter-chart.ts` | A services company's first chart of accounts |
| `src/app-layer/usecases/erp/self-charge-protocols.ts` | The protocol table's one writer |
| `src/app-layer/usecases/erp/sales-documents.ts` | Writing and printing an invoice |
| `prisma/migrations/20270405100000_erp_vat_month` | The protocol table, the bill's rate, the second layout |
| `src/app/t/[tenantSlug]/(app)/erp/{books,invoices,bills}`, `erp/_parties` | The screens: the books' set-up in nine steps, invoices, supplier bills and protocols, customers and suppliers |
| `src/lib/erp/{setup,parties,invoices,bills}-ui.ts` | What those forms send and what they lack; pure, unit tested |
| `src/app-layer/usecases/erp/{party-facts,bill-parties}.ts` | What a list row needs beside its own record, read once per page |
| `tests/integration/erp-vat-month.test.ts` | One January 2027 from invoices to files |

## Decisions

- **Amounts are never taken from the caller.** The server prices each line from
  its details and refuses a stated amount that differs, so the PDF, the ledger
  and the register agree to the cent.
- **Invoice and protocol numbers are digits only.** The registers and чл. 114
  want ten digits. A series with a letter prefix is refused when a policy is
  written; one already approved keeps working until its next version.
- **No invoice leaves incomplete.** Without the seller's address, the buyer's
  address or a ground at 0% the write is refused before a number is used, so
  the series has no gap for a document nobody could send.
- **The ten-day limit for issuing starts 1 July 2028**, with § 32 of the
  amending act, and only for an invoice whose tax point is on or after it.
- **A credit note from a supplier is not captured.** It is reported with a
  typed tax record and a manual journal, as before.
- **The SAF-T company and party profiles are the address book.** Invoices read
  the address and IBAN from them rather than from a second copy.
- **The books are set up at `/erp/books`, not in the admin console.** What the
  page writes are accounting records: the company, its months, its numbering
  policy, its opening entry. An accountant with the accounting keys and no admin
  role has to reach it, and the console admits only owners and admins.
- **The set-up is one page of steps, each read from its own record.** It keeps no
  progress of its own, so it cannot say a step is done that another page undid.
- **An invoice is checked on a second step before it is issued**, because its
  number cannot be given back. The figures there come from the server's own
  pricing functions.
- **A number's "valid from" starts at the book's first day**, not today: a
  document dated before it would not carry the number.
- **A bill, a policy, a НАП authority and an opening entry each need a second
  person.** Only the VAT return has a one-person setting. A company run by one
  person therefore needs its accountant as a member of the workspace.
- **A protocol writes no ledger entry.** With full credit it charges and
  deducts the same amount, so the VAT accounts and the return still agree.

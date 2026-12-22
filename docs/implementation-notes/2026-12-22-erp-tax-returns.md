# 2026-12-22 — VAT and VIES returns (Inflect Business P17)

**Commit:** see the pull request that adds this note.

## Design

ERP prepares a Bulgarian book's monthly VAT return and VIES statement. It
never sends them: a person downloads the files, files them in НАП's portal
and records what НАП answered.

```
issued/voided sales documents, approved supplier bills, typed records
   │  one decision per document (ErpTaxEntry, replaced, never rewritten)
   ▼
dated ruleset ── VAT codes → register columns → return boxes → VIES rows
   ▼
ErpTaxPackage (figures, facts, blockers, one hash) + ErpTaxPackageFile (exact bytes)
   │  bridge groups that differ are signed off by a person
   ▼
submit → approve by somebody else → hand off → НАП's receipt → processing answer
```

- **Rules are code, dated and sourced** (`src/lib/erp/vat/ruleset.ts`). A code
  is chosen by the document's tax point and a ruleset by the period. A period
  outside the ruleset has no rules, so nothing is prepared for it.
- **An accountant's opinion is a record.** U10 is open, so a package stays a
  draft until a person who may approve accounting records an approving review
  of that exact ruleset hash.
- **The builder is pure.** `package.ts` turns frozen facts into the same bytes
  and hashes every time, and `validate.ts` reads the files back by position
  without sharing the builder's code.
- **The filing obligation is P14's.** A package links to the
  `ErpFilingObligation` it answers. A receipt gives the incoming number and
  closes nothing; only an accepting answer marks it filed.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/vat/*` | Rules, classification, registers, layouts, validation, VIES, bridge |
| `prisma/schema/erp-tax.prisma`, migration `20261223110000_erp_tax_returns` | Nine tables and their guards |
| `src/app-layer/usecases/erp/tax-{entries,rules,sources,packages,filings,approver,support}.ts` | The commands and reads |
| `src/app/api/t/[tenantSlug]/erp/tax/**` | The API |
| `src/app/t/[tenantSlug]/(app)/erp/tax/**` | The screens |

## Decisions

- **A changed document sends a draft back and never touches an approved
  package.** A late note is HELD until a second person states how the filed
  period is corrected: in the month it was found, by replacing the files
  before the deadline, or by written notice.
- **VIES reads the tax code, never the address.** An EU customer charged
  Bulgarian VAT gives no row, and a domestic month gives no file.
- **The amounts are the document's.** A person chooses the treatment and
  never types a total for a captured document.
- **The files are stored encrypted as bytes in the row**, not in object
  storage, so a package, its files and its hashes commit together.
- **A second person approves, unless the workspace's owner says otherwise**
  (owner decisions, 2026-12-22). `ErpTaxApproverSetting` is one setting per
  book, on until changed, with every change kept. Only a signed-in OWNER
  changes it. It covers the return and each held decision (a late correction
  or a document left out). With it off, whoever prepared, submitted or signed
  a return may approve it, and the row, the packet and the audit entry carry
  `approvedAlone` (`decidedAlone` on a decision). The mark is never removed.
- **The database holds the separation too.** Its constraints and triggers
  refuse an approval by the preparer, submitter or signer while the book needs
  two people, a lone approval that is not marked, a changed file or figure, and a filing marked
  FILED without its accepted package. Its write-once triggers admit a key
  rotation's re-wrap and nothing else.
- **`ErpTax*` rows have no DELETE for `app_user`.** They are statutory
  records.

## Known limits

The record widths come from a secondary copy of the regulation's annexes.
НАП's own examples and checking program could not be reached, so a real
upload is still to be proved. Triangulation, call-off stock, the margin and
one-stop-shop schemes, cash accounting, domestic reverse charge, private use
and bad debts block with a reason instead of being guessed.

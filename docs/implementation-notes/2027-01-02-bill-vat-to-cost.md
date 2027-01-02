# 2027-01-02 — VAT that may not be deducted goes to the cost of the bill, and December waits for it

**Commit:** see the pull request that adds this note.

## Design

A bill is posted with its whole tax on a VAT account (4531). A return may then take only a part of it. The rest stood on the
account for ever: no entry moved it, and the close could only warn
(`2027-01-01-moved-bill-claimed-part.md`). The roadmap had left the question to an accountant. The owner sent the Accountancy
Act, and on 2 January 2027 the law was read for the answer.

| Question | Answer | Where it is read |
|---|---|---|
| Where does it go? | To the cost of what was bought | СС 16 т. 4: the cost includes „митата и невъзстановимите данъци“. СС 2 т. 5.1: „невъзстановимите данъци и акцизи“. ЗСч чл. 24 ал. 2 and чл. 26 ал. 1 т. 9 point to the standards. IAS 16.16(a) and IAS 2.11 say the same |
| On which day? | The bill's own month while it is open, else the first open month | ЗСч чл. 26 ал. 1 т. 4 (accrual); the legal period is the year (§ 1) |
| How? | By a correcting entry. Not by entering the bill again under another number | ЗСч чл. 11 ал. 1 т. 4; чл. 6 ал. 1 т. 1; чл. 8 |
| Must the month wait? | No. The yearly statements must be right | ЗСч чл. 24 |
| May the credit come later? | Yes: in the bill's period or one of the next twelve. So a claim in March is proper, and December does not wait for a bill January claims | ЗДДС чл. 72 |
| Is the partial credit final? | No. It uses last year's share, and December's return corrects it | ЗДДС чл. 73 ал. 2, 5, 6, 8; ППЗДДС чл. 65 |

Read on kik-info.com on 2 January 2027: ЗСч as amended by ДВ 113/2026, ЗДДС by ДВ 110/2026, СС 2, СС 16 and ППЗДДС.
**Read in the law, not confirmed by an accountant.**

### The entry

Debit the cost account, credit the bill's own VAT account. One journal through `postErpSourceEvent`, under a source system of
its own, `ERP_BILL_TAX`, with the bill as its source id and `TAX_TO_COST` as its effect.

- **Its own source system**, not the bill's: everything that reads a bill's posting (purchase matching, open items,
  SAF-T's purchases, stock costing) filters on `ERP_BILLS`, and must not count this entry as a second bill.
- **The amount is never typed.** It is what stands on the VAT account, as far as it is the bill's tax, less what the return
  that reports the bill takes (`taxLeftForCost`). The screen sends back the amount it showed, and another one is refused.
- **It is asked again under the book's lock**, so two people at once post once.
- **The cost account** is the bill's own, and may be changed to another one that no subledger keeps.
- A restricted account leaves a draft for a second person, as every posting does.

### One calculation for the button and for the close

`postedBillTaxInTx` and `taxOfBills` (`usecases/erp/bill-tax.ts`) say what stands and what is claimed. The dialog, the
month's close and December's hold all read them.

| Worked example, a bill of EUR 80.00 and 16.00 | To the cost | VAT account after | Cost after |
|---|---|---|---|
| Two fifths claimed | 9.60 | 6.40, which the return claims | 89.60 |
| Nothing claimed | 16.00 | 0.00 | 96.00 |
| USD 100.00 and 20.00, booked at 0.92, returned at 0.93, two fifths claimed | 10.96 | 7.44 | 102.96 |
| Four bills with 0.21 of tax each, two fifths claimed | 0.13 each | 0.32, and the return claims 0.34 | |

The last row is rounding. A return rounds the month once, an entry rounds its bill. The two cents are in the group a person
already signs (`PARTIAL`).

### The close

| | January to November | December |
|---|---|---|
| Tax of a bill no month claims and that is not in the cost | `VAT_NOT_CLAIMED` warns, for the bills posted in that month | `VAT_YEAR_NOT_IN_COST` holds the month, for the bills of the whole year |
| Moved to the cost, and the bill decided otherwise or taken out of every return afterwards | `VAT_COST_CHANGED` warns | `VAT_YEAR_COST_CHANGED` holds |
| The same, and a fixed asset carries the tax in its cost | `VAT_COST_IN_ASSET` warns | `VAT_COST_IN_ASSET` warns |

The warning now covers every bill of the month, not only one a second person moved, because all of them can be put right.
A move after the month's return was approved is explained in `VAT_MOVEMENT`, never a new difference. In the return of a later
month the entry is in the group of tax that may not be deducted, not in the one for timing.

`claimedLaterMinor` takes the entry as it stands, and as much of the bill's own posting. So neither who claims the rest, nor a
share recorded later, nor another rate in the return turns a bill put right into a difference again.

December looks at the whole year also where the company left the VAT register before it: the entry may then stand in a month
that is not registered, and is not taken for one that should not be there.

### Taking it back

It is reversed like any journal and can then be made again. Three rules keep the two entries in order:

- the bill's own posting is not reversed while its tax stands in the cost (`ERP_TAX_TO_COST_STANDS`);
- nothing is moved while the bill's reversal waits as a draft (`ERP_TAX_TO_COST_BILL_REVERSED`);
- tax a fixed asset carries in its cost stays there (`ERP_TAX_TO_COST_IN_ASSET`), because the register has no change of an
  asset's cost. December does not wait for what nobody can do here; it says it, and the entry is an accountant's;
- it is reversed in the first open month from its own on (`ERP_TAX_TO_COST_REVERSE_MONTH`), and made again no earlier than
  that. A December entry reversed in January and made again in December left December with the tax in its cost twice.

### Fixed assets, and the one migration

An asset could not cost more than its bill's net amount, in the usecase and in the trigger `erp_fixed_asset_guard`. The limit
is now what the bill put on its cost account: its posting and the moved tax. For a bill with all its tax to recover that is the
net amount, as before. It also lets an asset take the gross of a bill posted with its tax as a cost, which СС 16 asks for and
the old limit refused. The migration replaces that one function. It adds no table and no column.

## Files

| File | Role |
|---|---|
| `src/lib/erp/vat/tax-to-cost.ts` | The rule, pure |
| `src/app-layer/usecases/erp/bill-tax.ts` | What a bill has on its VAT account and what its return takes |
| `src/app-layer/usecases/erp/bill-tax-to-cost.ts` | What may be done about a bill now, and the entry |
| `src/app-layer/usecases/erp/close/sources/vat.ts` | The warnings, December's hold, the explained move |
| `src/app-layer/usecases/erp/tax-packages.ts`, `src/lib/erp/vat/bridge.ts` | The entry in the return's comparison with the books |
| `src/app-layer/usecases/erp/journals.ts` | The order of reversals |
| `src/app-layer/usecases/erp/assets/sources.ts`, the migration | The asset's limit |
| `erp/bills/[billId]/` | The button, the dialog, the notice and the link to the entry |
| `docs/user/guide/erp/vat-in-the-cost.md` | The help page |

## Decisions

- **The owner chose: January to November warn, December waits.** The law asks for the true cost in the yearly statements.
- **A person does it.** An API key, an agent and a job are refused. Nothing is posted by itself.
- **A share of the year recorded later does not reopen a bill already put right.** The difference is a line of December's
  return, not a change of each bill. Where that difference goes in the books is open, and ERP writes no entry for it.
- **The old way round no longer stands.** Entering a bill again as `0000000702-A` gives the books a number no document has.
- **Known limits.** A bill left out of every return is not named, because nobody decided what may be claimed of it. Goods
  in stock or sold, and an asset already registered, do not pick the amount up: the person chooses the account. December
  looks at the bills of its own year only. The asset form still proposes the net amount.
- **From 1 July 2028** a mistake in a filed return is put right by filing that period again (ЗДДС чл. 126 ал. 3; V17 in
  `docs/inflect-business/bulgaria-roadmap.md`). ERP follows the rule in force now.

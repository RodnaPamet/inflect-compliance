# 2027-01-01 — A moved bill whose tax is not all claimed: measured, and left as it is

**Commit:** see the pull request that adds this note.

## Design

A bill arrives after February's VAT return was filed. Its tax is claimed in March. That can be decided in two ways, and
February's close reads them differently:

| How | What February's close takes as explained |
|---|---|
| Claimed straight in March, by one person | The part March claims, while the books agree (`claimedLaterMinor`) |
| Decided for February and moved to March by a second person | The whole tax (`movedElsewhere`) |

The roadmap asked for the second to follow the first. Measured on one bill of EUR 80.00 with EUR 16.00 of tax, posted as
tax to recover:

| What March claims | Straight | Moved today | Moved, with the repair |
|---|---|---|---|
| All of it | nothing said | nothing said | nothing said |
| Two fifths, EUR 6.40 | EUR 9.60 differs | nothing said | EUR 9.60 differs |
| None | EUR 16.00 differs | nothing said | EUR 16.00 differs |

So the gap is real. The repair was written, and every other test of the suite stayed green, the year of ordinary months
included. It is not in the product, because the month it stops can be put right only by entering the bill under a number
its supplier did not give it.

The EUR 9.60 belongs to the cost. It stands on account 4531, and no entry moves it from there:

| What a person would try | What ERP answers |
|---|---|
| A journal | `ERP_CONTROL_ACCOUNT_PROTECTED` |
| A closing entry | `ERP_CLOSE_ACCOUNT_CONTROL` |
| Reverse the bill and post it again with its tax as cost | `ERP_SOURCE_PAYLOAD_CHANGED` |
| Enter the bill again under its number | `ERP_BILL_DUPLICATE` |
| Prepare February's accepted return again | `ERP_TAX_PERIOD_FILED` |
| Close March first | `ERP_PERIOD_EARLIER_OPEN` |

**One way does work.** The bill is taken back, entered again under another
number (`0000000702-A`), posted as a cost, and left out of the returns by two people. The first record stays in the
VAT register under the bill's own number. February closes, the cost is EUR 96.00 and nothing is left on 4531. What it costs:
the supplier's account shows a number the supplier never gave, and a SAF-T file reports that number, with the code for no tax.
Of a partly deducted bill, the part that is claimed is then on no VAT account.

Two other ways are wrong. One is to claim tax that may not be claimed. The other is to put the bill in February by a written
notice, which sends НАП a changed return only so that a month can be closed.

A bill claimed straight is held like this today, and the second person's move is the easy way out. The repair would have
shut it.

## Files

| File | Role |
|---|---|
| `tests/integration/erp-cross-document-mistakes.test.ts` | The gap as a `NOT CAUGHT` test, the refusals above, the way that works, and that a moved bill is counted once |
| `src/app-layer/usecases/erp/close/sources/vat.ts` | Says why a moved bill is taken whole. Comments only |
| `docs/reasoning/ROADMAP.md`, `docs/reasoning/Review.csv` | The outcome, and the owner's four answers of 1 January 2027 |

## Decisions

- **The order is turned round.** First ERP takes posted tax that is not deducted to the cost. Then the close may wait for it.
  The repair itself is small: read the moved bills in `claimedLater` and leave `movedElsewhere` the sales documents.
- **Nothing else names the tax.** March's return calls the bill matched when none of its tax is claimed. When a part is, a
  person signs for EUR 6.40 as the correction of an earlier month, and the EUR 9.60 is not shown.
- **With the repair, the books need not match the claim exactly for a moved bill.** A second person decided it. A foreign
  bill posted at another rate than its tax may differ by a few cents, and only those cents should differ.
- **A sales document moved to another month stays whole in any case.** Output tax is owed in full. It has no deduction and no
  coefficient, and a credit note is the same with the other sign.
- **A bill under reverse charge has nothing to explain.** The supplier charges no tax, and the protocol writes no ledger
  entry, so no line stands on a VAT account.
- **Tax posted as a cost from the start needs nothing.** "Recover the VAT" is ticked by default when a bill is posted. Without
  it nothing stands on the account, and the month is quiet.
- **An ordinary month keeps such tax on the account too.** A bill with a partial credit in its own month also leaves the rest
  on 4531. There a person signs for the difference on the return, and the close compares with what was signed.
- **Found beside it and not repaired.** A bill is taken back out of a filed month and entered again, and the new one is moved
  by a second person. The close then says EUR -16.00 although the books are right, because the two functions do not see each
  other's bills. Claiming the new bill straight in March says nothing. The test records it.

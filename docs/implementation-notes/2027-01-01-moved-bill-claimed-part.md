# 2027-01-01 — A moved bill whose tax is not all claimed: the close warns, and does not wait

**Commit:** see the pull request that adds this note.

## Design

A bill arrives after February's VAT return was filed. Its tax is claimed in March. That can be decided in two ways, and
February's close reads them differently:

| How | What February's close takes as explained |
|---|---|
| Claimed straight in March, by one person | The part March claims, while the books agree (`claimedLaterMinor`) |
| Decided for February and moved to March by a second person | The whole tax (`movedElsewhere`) |

**The owner decided on 1 January 2027: warn, do not hold the month.** The month still takes the moved bill whole, so it
agrees. Beside that, the VAT line says how much of the tax no month claims (`taxNotClaimed`).

The roadmap had asked for the second way to follow the first, which holds the month. Measured on one bill of EUR 80.00 with EUR 16.00 of tax, posted as
tax to recover:

| What March claims | Straight | Moved, before | Moved, as first planned | Moved, now |
|---|---|---|---|---|
| All of it | nothing said | nothing said | nothing said | nothing said |
| Two fifths, EUR 6.40 | EUR 9.60 differs | nothing said | EUR 9.60 differs | warns of EUR 9.60 |
| Two fifths, the year's share not recorded yet | EUR 16.00 differs | nothing said | EUR 16.00 differs | warns that the amount is not known |
| None | EUR 16.00 differs | nothing said | EUR 16.00 differs | warns of EUR 16.00 |

So the gap was real. The repair that holds the month was written, and every other test of the suite stayed green, the year of ordinary months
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

### The warning

- **Which bills.** A supplier bill a second person moved, whose tax stands on a VAT account of the month that is being
  closed. What stands there, as far as it is the bill's tax, less what the return that reports it takes as credit.
- **Which month.** The one the bill stands in. The month that claims it says nothing of it.
- **Several bills are one line**: their numbers, how many, and one sum. If one of them is not known, no sum is given.
- **When it goes.** When the tax is claimed in full, or the bill is taken back, in whichever month. A bill posted as a cost never raises it.
- **What it moves.** Nothing. It is outside the watermark and is left out of a freeze. A locked month is not read again.

### A bill entered again, and then moved

A bill is taken back out of a filed month and entered again. Claimed straight in March, the new one met the old one. Moved by
a second person, it did not, and the close said EUR -16.00 although the books were right: `movedElsewhere` and
`claimedLater` did not see each other's bills. `claimedLaterMinor` is now told what the moved bills added, and a bill taken
back is met by that too. Only as far as it goes: a moved bill with EUR 4.00 of tax leaves EUR -12.00. A moved bill that is
itself taken back meets nothing.

The two meet by their sums. A moved bill that has nothing to do with the one taken back meets it too, and that hides
nothing: the bill taken back is then in no return and not in the books, and the moved one is in both. One taken back and still in a
return is not met, and the month says EUR -16.00 beside an equal moved bill. Left out of its own month's return
later, it makes that return out of date.

### What is still not told apart

A late bill is claimed in March, and then taken back while the claim stays. Nothing stands in February, so February is right
to say nothing. March's return shows EUR 16.00 in box 41 with no finding. Its bridge asks a person to sign
`PRIOR_CORRECTION`, as it does for every late claim, and March's close agrees with what was signed. Tried in a test run; not
to be built now.

## Files

| File | Role |
|---|---|
| `tests/integration/erp-cross-document-mistakes.test.ts` | The warning, a locked month, the bill entered again, the refusals above, the way that works, and the late bill taken back as a `NOT CAUGHT` test |
| `src/app-layer/usecases/erp/close/sources/vat.ts` | `taxNotClaimed`; the moved sums are handed to `claimedLater` |
| `src/lib/erp/vat/claimed-later.ts` | What was taken back is met by moved bills too |
| `src/lib/erp/close/contract.ts`, `close-ui.ts`, `BlockerList.tsx` | A line of the close may carry one amount, in the month's currency |
| `docs/reasoning/ROADMAP.md`, `docs/reasoning/Review.csv` | The outcome, and the owner's four answers of 1 January 2027 |

## Decisions

- **Before the month may wait, ERP has to take posted tax that is not deducted to the cost.** That needs an accountant's
  answer. Until then there is nothing ordinary to ask of a person, so the close tells and does not hold.
- **Not known is never zero.** A partial credit has no amount before the year's share is recorded, so the line has its own
  sentence for it.
- **The amount follows the year's share.** If that is recorded again, the amount changes with it. The yearly correction of
  partial credit is not in it.
- **The amount is counted bill by bill.** The return takes the year's share of the sum of all its bills, so the two may differ
  by up to half a cent for each bill with a partial credit. Four bills with EUR 0.21 of tax each: the warning says EUR 0.52, and the return leaves EUR 0.50.
- **A supplier's credit note cannot be one of them.** A bill in ERP has no amount below zero. A credit note is typed by
  hand for the return and posts nothing.
- **Nothing else names the tax.** March's return calls the bill matched when none of its tax is claimed. When a part is, a
  person signs for EUR 6.40 as the correction of an earlier month, and the EUR 9.60 is not shown.
- **In the repair that was not built, the books need not match the claim exactly for a moved bill.** A second person
  decided it. A foreign bill posted at another rate than its tax may differ by a few cents, and only those cents should
  differ.
- **A sales document moved to another month stays whole in any case.** Output tax is owed in full. It has no deduction and no
  coefficient, and a credit note is the same with the other sign.
- **A bill under reverse charge has nothing to explain.** The supplier charges no tax, and the protocol writes no ledger
  entry, so no line stands on a VAT account.
- **Tax posted as a cost from the start needs nothing.** "Recover the VAT" is ticked by default when a bill is posted. Without
  it nothing stands on the account, and the month is quiet.
- **An ordinary month keeps such tax on the account too.** A bill with a partial credit in its own month also leaves the rest
  on 4531. There a person signs for the difference on the return, and the close compares with what was signed.

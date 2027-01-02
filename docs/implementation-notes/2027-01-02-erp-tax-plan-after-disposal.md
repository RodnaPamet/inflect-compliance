# 2027-01-02 — What a disposal does to an asset's tax depreciation (Inflect Business P35)

**Commit:** the pull request "ERP: no tax depreciation for the month an asset leaves"

## Design

Reading the accountant's open questions against the law settled one that P19 had
left as a warning. ЗКПО, чл. 60:

- **ал. 2**: an asset taken off the books leaves the tax plan at the **start** of
  the month it is taken off, so that month carries no tax depreciation.
- **ал. 3, т. 1 and ал. 4**: an asset the books had already written off in full
  stays in the tax plan until tax has written it off too, whatever became of it.

The register still charges whole months before a disposal, for both plans. The
correction is made where the figures are filed:

- **Corporate tax return** (`src/lib/erp/cit/disposals.ts`): the month's own
  charge moves from annual tax depreciation (row 1 of the decreases) to the tax
  value of assets written off (row 2). The tax is the same either way.
- **The same return, an asset the books had written off in full**: its tax value
  is no longer deducted at once. The return names it and what is left, and each
  year's part is added by hand on row 1.
- **SAF-T, the yearly asset file**: the tax plan leaves the month out, and an
  asset whose plan goes on shows no month of leaving it for tax.

## Decisions

- **The register is not changed.** Approved batches are never altered, and a
  disposal asks for its month to be charged first. Correcting in the two files
  also covers every disposal already recorded.
- **Later years of a plan that goes on are by hand.** The register stops at the
  disposal. Case by case this is a laptop or a phone, and the return says so.
- **The rules stay NOT_REVIEWED.** The law is read, not confirmed by an
  accountant.

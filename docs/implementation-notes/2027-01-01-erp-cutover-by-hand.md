# 2027-01-01 — A shorter move to ERP for a company that files by hand

**Commit:** see the pull request that adds this note.

## Design

P27 made ERP the writer of an area only after a cutover with a full checklist:
21 lines for tax filings alone, ten of them drills. That fits a company that
leaves another system. A small company that only wants its VAT files, and uploads
them itself, was asked for the same.

`ErpCutover.setupKind` is `FULL` (the default, and every earlier row) or
`BY_HAND`. The kind decides three pure functions in `src/lib/erp/cutover/plan.ts`
and nothing else: which lines the checklist has (`cutoverLines`), which tax
services it answers for (`cutoverServices`) and who signs (`capacitiesFor`). For
VAT filings alone that is nine lines and three signatures.

The gate every act asks (`assertErpEffectsOpenInTx`), the freeze, the signed hash,
the owner's start on the day, the way back and the close are unchanged.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270411100000_erp_cutover_setup_kind` | The column, its CHECK, the kind fixed by the step trigger, and a trigger on the areas |
| `src/lib/erp/cutover/plan.ts` | The lines, services and signatures per kind |
| `src/lib/erp/cutover/setup-kinds.ts` | The kinds and `byHandRefusal`, apart from `plan.ts` because the browser reads them and `plan.ts` hashes |
| `src/app-layer/usecases/erp/cutover/cutovers.ts` | Plans the kind, refuses what it does not cover by name |
| `src/app/t/[tenantSlug]/(app)/erp/cutover/PlanModal.tsx` | The choice, in the person's words |

## Decisions

- **Lines are left out, no check is loosened.** The accountant's review of the
  rules, a second person's approval of each return and the owner's and
  controller's signatures are asked where they always were.
- **Two drills stay.** Somebody who uploads files has to know what to do when the
  portal refuses one, and how to correct a return that was accepted.
- **The services in use, not every one a company could have.** The annual
  corporate tax return is left out while VAT is in use, because its first filing is
  months away and has its own rules to review. With no service in use the
  full list applies, so the checklist never answers for nothing.
- **The kind is in what is signed**, only for `BY_HAND`, so the content of a full
  freeze, and its hash, are what they were.
- **The release gate (`usecases/erp/release-gate.ts`) is not told.** It goes on
  listing a missing trial month and restore drill, which is true, and it
  stops nobody.

# 2027-01-01 — A margin beside an earlier year (Infleqt Audit 8d)

**Commit:** see the pull request for #6265.

## Design

Owner decisions of 1 January: two runs are compared whole, whatever periods each was made by; a
rate that moved by the later run's sharp points is marked; the earlier run is of an earlier audit
of the same client workspace and not set aside.

Nothing is stored. Each read compares the two stored runs:

- **The earlier run** must be a margin of another audit of the workspace, not set aside, over
  sales that end before the later's (`COMPARE_SAME_AUDIT`, `COMPARE_SET_ASIDE`,
  `COMPARE_NOT_EARLIER`). The candidates (`…/comparable`) are the workspace's other margins, the
  newest first, with the earlier ones kept and a currency that cannot be compared named.
- **Products**: one statement joins the two runs' listed products by code (`compareListed`), numbers
  them (the later year's largest revenue first, then the earlier's, then the code in byte order),
  narrows by which (all, marked, one year only) and counts each. `moved` is the same arithmetic
  as `marginMove` over the two whole runs; the page's rows are recomputed with `isMoved`, and the
  test holds the statement's filter to the rule.
- **Groups and the whole** come from the stored figures, in `compareGroups`.
- **Currency**: the earlier year's revenue and cost are turned into the later's currency at the
  fixed lev-euro rate, each half away from zero to the millionth, and the margin is what is left
  of them. A rate is judged on the figures as stored: it has no currency.

A product in one year only says why, from what the other run says of itself: `NOT_SOLD` when it
lists every product, `NOT_LISTED` when it keeps only its largest, `NOT_CHOSEN` when it was made
over chosen groups.

## Files

| File | Role |
| --- | --- |
| `lib/audit-inventory/margin-compare.ts` | the rules: conversion, a moved rate, why a product is missing, the groups |
| `repositories/AuditInventoryRunRepository.ts` | `marginsOfOtherAudits`, `compareListed` |
| `usecases/audit-inventory-margin-compare.ts` | the candidates and the comparison |
| `runs/[runId]/compare`, `runs/[runId]/comparable` | the two GET routes |
| `profitability/[runId]/MarginCompare.tsx` | the section on the run page |

## Decisions

- **Only listed products are joined.** A run keeps its 10,000 largest; beyond them nothing is
  stored, so a product missing from a run that keeps only its largest is "not listed", never
  "not sold".
- **The later run's threshold decides.** Each run keeps the auditor's sharp points; the later one
  is the one being audited. A run made before 8b has none and takes the default, 10.
- **Only the lev and the euro are converted**, at the fixed rate, as everywhere else in the
  inventory work; any other pair is refused, and the choice says so before it is made.

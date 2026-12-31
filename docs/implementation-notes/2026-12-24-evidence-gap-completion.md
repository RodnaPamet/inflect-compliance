# 2026-12-24: the evidence-gap panel, completed against its plan

Completion package FC1. An audit read the evidence-gap work (F0', F1', F2 and part of
F6 in `docs/reasoning/ROADMAP.md`) against the plan it came from and found rules never
built, scenarios never run and drops never stated. This closes them for the evidence-gap
half. The invoice chain's share of the same findings is package FC2.

## What was wrong

1. **A requirement read as "through a mapping" beside a control of its own that kept its
   evidence.** The inherited panel next to it leaves such a requirement out.
2. **Nothing said how much of a requirement's support goes.** One control of three lapsing
   looked like the last one lapsing.
3. **The order was by raw id**, so an item lapsing tomorrow could sit below one lapsing in
   a month.
4. **The mapping named was the first by id**, "related" beside an "equal" one.
5. **Requirements outside the chosen packs were listed**, which the same tab calls out of
   scope.
6. **The panel did not say when it was assessed**, and an evidence title was plain text.
7. **NIS2's mappings were left out in silence**, here and in inherited coverage.
8. **"Showing the first 2,000 results"** led banners over counts, where nothing is listed.
9. **No metric** counted an answer or timed it.

## Design

```
projection (tenant-wide)                 usecase (one framework)
  losses, reviewDue, + keptControlIds ─▶  own requirements in the CHOSEN packs
  each control: lapsesAt                  one read: links of controls holding evidence now
  mappings strongest first                  ├─ kept       → "still supported by N"
                                            ├─ due        → "N rest on evidence due for review"
                                            └─ any kept   → mapped routes dropped
                                          impact: FULL only if linked and nothing else kept or due
                                          order: FULL, linked, soonest lapse, code, id
```

`lapsesAt` is when the last of a control's items stops counting: the latest, over its
items, of each item's first date to pass. The panel prints every date up to the one that
ends an item, so the date the list is ordered by is always on the page. The read of this
framework's evidenced links replaces the one that answered only for the affected
controls, so the count of reads is unchanged.

The banner over a count takes `lead="limit"`: "Reading stopped at its limit of N". The
default stays for lists that really stop at N rows.

`findUnalignedMappings` reads the table the mapping reports join NIS2 through, to name
what is left out. It reaches nothing through it. The Frameworks list's hint, which works
twelve reports out at once and shows no names, does not ask for it.

## Files

| File | Role |
|---|---|
| `src/app-layer/services/evidence-gap-projection.ts` | `lapsesAt`, the order, `keptControlIds`, strongest mapping first |
| `src/app-layer/usecases/framework/evidence-gaps.ts` | Direct precedence, `impact`, the counts, pack scope, the metric |
| `src/app-layer/repositories/EvidenceGapRepository.ts` | One read of a framework's evidenced links |
| `src/app-layer/services/unaligned-mappings.ts` | Mappings not followed, by name |
| `src/lib/observability/metrics.ts` | `evidence_gap.report.count`, `evidence_gap.report.duration` |
| `EvidenceGapPanel.tsx`, `UnalignedMappingsNotice.tsx`, `InheritedCoveragePanel.tsx` | What the panels say |
| `TruncationBanner.tsx` and its callers over counts | `lead="limit"` |
| `deploy/vm-check/remote.sh`, `vm.sh`, `vm-check.yml` | The `evidence-gap-prevalence` check |
| `tests/helpers/evidence-gap-fixtures.ts`, `evidence-gap-semi-join.ts` | Shared fixtures; the SQL reference |

## Decisions

- **A mapped requirement is never a whole loss.** A mapping says two obligations overlap,
  not that this one rested on that control.
- **A control due for review does not hide a mapped requirement; one that keeps its
  evidence does.** Until somebody acts, the first may be gone by the horizon too.
- **An item whose review date passes before it is archived shows both dates.** Ordered by
  the first and showing only the second, the list looked unsorted. Showing the review date
  alone would offer a scan as the remedy for an item that is archived anyway. `cause` stays
  what ends the item, now the earlier of archive and expiry; `reviewFirst` says the review
  date comes before it.
- **"No evidence gap" speaks only for requirements in scope.** Leaving out the packs a
  workspace did not choose made the old sentence, "every applicable control on this
  framework", false for a control linked only to one of those.
- **The tenant-wide projection keeps every route.** Precedence and pack scope are one
  framework's questions, so the usecase asks them.
- **`reach` stays, though one SQL statement does the counting for less.** The figures and
  the reason are in the roadmap. The statement is kept as a test reference.
- **No source-revision marker.** Nothing is stored, so there is nothing to go stale but an
  open page, which shows its date. The roadmap says when one would be needed.
- **The 60 and 120 review questions are dropped, and said to be.** Seeded random tenants
  with a held-out range replace them. The owner has not been asked to accept that.
- **The VM check was written and not run.** It prints one row of counts, and
  `tests/integration/evidence-gap-prevalence-check.test.ts` runs the statement itself
  against the projection.
- **A refused refresh keeps the last answer on the open page.** The reader had already
  been shown it; it stays under its date, and every link in it asks for permission again.

## Evidence for the review register

For whoever corrects `docs/reasoning/Review.csv`, which this change does not touch.

- Behaviour changed here has a test that fails on the code before it: the order, direct
  precedence, `impact`, the strongest mapping, pack scope, the unaligned notice, the
  metric, the assessed date, the evidence links and the banner's lead.
- These passed on the old code as well. They were missing tests, not faults: a retired
  requirement, a live SUBSET mapping, the expiry instant, two items lapsing on different
  dates, mutual mappings, a revoked link, 1,999 / 2,000 / 2,001 edges, the other two
  bounds, revoked and changed access, a changed mapping, the switch off and on again, two
  organizations, the module profiles and the API key.
- The 40 held-out seeds agreed on their first run. A changed boundary (`<` made `<=` in
  the retention rule) was caught by the development seeds.
- The panel was opened at 360 px in Bulgarian and in English, in Chromium against a
  production build with live figures. That found one fault jsdom cannot see: the Bulgarian
  full-loss badge ran past the card, where the page clips it. The two badges beside a
  requirement wrap now, and `mobile-framework-control-names.spec.ts` checks that nothing
  in either panel reaches past its card (it failed on the build before the change).
- Not done: no production figure was read, no reviewer's time was measured, and the
  independent review the original plan asks for has not happened.

## Risk and rollback

No schema, permission or audit change, and nothing here writes. The response gains
fields, and its one reader ships with it; a page open across the deploy keeps its old
answer until the next refresh, and the new page reads an old answer without the new lines.
The Coverage tab makes a few more bounded reads, of catalogue rows and pack choices.
The VM check runs in a read-only transaction and only when the owner approves a run. To
undo it, revert the commit, or turn the switch off for a workspace: the panel then
computes nothing.

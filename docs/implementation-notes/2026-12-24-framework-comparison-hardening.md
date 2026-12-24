# 2026-12-24: the framework comparison says what the mappings support

Hardening package F1, from the review of the two mapping reports on the
framework page (`2026-12-18-mapping-depth-routes.md`): a requirement's
Traceability sheet and "Compare with another framework".

## What was wrong

1. **Comparing from most frameworks reported nothing reached.** Every mapping set
   hangs off a framework's library row (`ISO27001-2022`). The Frameworks list hides
   that row behind its installable twin (`ISO27001`), and the comparison walked from
   the twin's rows alone. From 14 shipped frameworks every requirement of every other
   one read "Not reached — what it adds", while the Traceability sheet on the same
   page listed mappings.
2. **NIS2 reached nothing and was reached by nothing.** Its two representations share
   no code, so both reports said no mapping existed for obligations two shipped sets
   map.
3. **A chain of overlaps read as an overlap.** The strength of a chain was its weakest
   step. Two requirements that each overlap a third need not overlap each other.
4. **One comparison made hundreds of reads**, one per requirement visited (up to 671
   simulated, up to 270 in flight against a pool of 25), and again on window focus.
5. Smaller: the cut banner called "Not reached" a lower bound when it is an upper one;
   a failed inherited-reach computation left no trace; the sheet's "Broader" sat on the
   narrower requirement; the picker span for good when its list failed.

## Design

```
compareFrameworks → performGapAnalysis              traceRequirement
        │                                                  │
        └── resolveMappingReportSources ───────────────────┘
              family aliases (shared with coverage) + NIS2 alignment (reports only)
        → preloadMappingEdges: one read per level, at most depth + 1
        → resolveMapping, in memory, strengths COMPOSED per edge
        → analyzeGaps: best source under the open framework's own code, with its depth
```

**Composition** (`composeMappingStrengths`) reads each strength as a relation between
two sets of obligations and keeps only what follows. The table is in
`docs/requirement-mapping-sets.md`; a unit test checks it against every pair of small
sets. A composed strength never exceeds either step, so the minimum-strength filter
still prunes soundly. It is not the weaker step, though, so rank no longer picks the
better START of two same-depth paths: SUPERSET is better before an INTERSECT edge,
SUBSET before a SUBSET one. A node reached by both is extended from both, and reported
at the stronger.

**NIS2** (`domain/mapping-report-alignment.ts`) maps 15 articles to 12 library rows.
Three articles make up `NIS2-RE` and two `NIS2-GOV`; those are marked as parts, and the
part-of step is composed too, so DORA overlapping incident reporting as a whole reads
"Review needed" on each of the three notification articles rather than a claim about
each. Five articles have no library row and stay unreached.

## How far the shipped figures move

Computed over the 1,671 shipped edges at depth 3.

| Figure | Before | After |
|---|---|---|
| Trace findings, in all | 24,856 | 24,856 |
| … at Overlapping or stronger | 6,529 | 872 |
| Library-row comparisons (167 pairs with reach): reached | 21 | 21 |
| … partially reached | 1,629 | 499 |
| … review needed | 1,260 | 2,390 |
| … not reached | 2,064 | 2,064 |

Composition alone moves 1,130 requirements from "Partially reached" to "Review needed"
and none into or out of "Not reached". A direct mapping never moves.

From the rows a user can open, what they saw was "all not reached"; now, for example:

| Comparison | Total | Reached | Partially | Review | Not reached |
|---|---|---|---|---|---|
| ISO 27001 → SOC 2 | 17 | 0 | 5 | 5 | 7 |
| ISO 27001 → NIST CSF 2.0 | 11 | 0 | 3 | 7 | 1 |
| ISO 27001 → ISO 42001 | 62 | 0 | 0 | 43 | 19 |
| DORA → ISO 27001 | 93 | 1 | 10 | 22 | 60 |
| DORA → NIS2 | 20 | 0 | 6 | 6 | 8 |
| SOC 2 → AIUC-1 | 50 | 0 | 16 | 29 | 5 |
| NIS2 → ISO 27001 | 93 | 2 | 13 | 18 | 60 |

## What the composition reaches

`computeEffectiveStrength` is read only by `resolveMapping`, and that only by the two
reports. **Inherited coverage and per-agent risk coverage do not move**: they follow
one mapping, never a chain (`loadInheritedCoverage`), and a single step composes to
itself. `computeCoverage`, the SoA and readiness read no mapping at all, and the NIS2
table is kept out of the join key they use (`canonicalRequirementCode`); a test holds
that.

## Files

| File | Role |
|---|---|
| `src/app-layer/domain/requirement-mapping.types.ts` | `composeMappingStrengths` |
| `src/app-layer/domain/mapping-report-alignment.ts` | New: NIS2 article → library row |
| `src/app-layer/services/mapping-resolution.ts` | Composed strength, two starts per node, a bounded depth probe |
| `src/app-layer/services/mapping-report-sources.ts` | New: the rows a report's walk starts from |
| `src/app-layer/services/cross-framework-traceability.ts` | `analyzeGaps` reports own codes, route depth, NIS2 targets |
| `src/app-layer/usecases/gap-analysis.ts` | `preloadMappingEdges`; three unused loaders removed |
| `src/app-layer/repositories/RequirementMappingRepository.ts` | `findBySourceRequirements`, one read for a level |
| `src/app-layer/usecases/framework/mapping-reports.ts` | Both reports on the new sources; controls held on aligned rows |
| `src/app-layer/usecases/framework/inherited-coverage.ts`, `frameworks/page.tsx`, `FrameworksClient.tsx` | A failed reach is logged, named and shown |
| `src/lib/mapping-report-bounds.ts`, `src/lib/inherited-reach-cut-hints.ts` | The `MAPPING_EDGES` cut of the two reports |
| `FrameworkComparePanel.tsx`, `RequirementTraceabilitySheet.tsx`, `messages/*` | Hop count, direction labels, picker error, wording |

## Decisions

- **Overlap chains read Related** (owner decision, 2026-12-24).
- **One read per level, not the whole table.** The read stays proportional to what the
  walk can reach and needs no cut today; the bound (`MAPPING_WALK_EDGE_CAP`, 10,000) is
  shared across the levels and named in the report if it is ever met.
- **At equal strength the shorter route wins** the "Reached from" column, since the row
  now says how many mappings it took.
- **The reverse loaders were removed.** Nothing called them, and they flipped an edge's
  ends without turning SUPERSET into SUBSET, which a composition in order would now
  read wrongly.
- **A failure is not a cut.** `InheritedReachSummary.failed` stands beside `truncatedBy`,
  with its own notice: the cut banners name a limit, and a failure hit none. The log
  line carries the error's class and code, never its message.
- **Inherited coverage of NIS2 is unchanged.** It has the same missing join, but it
  counts a tenant's controls, and this package leaves everything that counts coverage
  alone.

## Risk and rollback

Read-only code: no schema, permission, audit or stored-data change. The visible risk is
that fewer rows read "Partially reached" than last week; that is the correction. Rolling
back is reverting the commit; nothing it wrote needs undoing.

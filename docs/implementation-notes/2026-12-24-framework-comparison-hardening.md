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
6. **`nis2-to-iso27001` read three NIS2 codes wrongly**, found in review once item 2
   put it in front of users. It took `NIS2-AS` for asset security, `NIS2-CH` for
   cryptography and hashing and `NIS2-CR` for cyber resilience. The library says
   security assessment, cyber hygiene and training, and cryptography. So the training
   article reached 8.24 Use of cryptography, and the cryptography article reached
   malware and vulnerability management.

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

**`nis2-to-iso27001` version 3** gives each of the three rows the controls it is about,
and moves the edges they held to the row whose library text names the subject. The
ISO 27001 library already relates its controls to these rows, and agrees on 8.24, 6.3,
8.15, 8.8, 5.12 and 8.7.

| Control | Was reached from | Now reached from |
|---|---|---|
| 8.24 Use of cryptography | `NIS2-CH`, Art.21(2)(g) | `NIS2-CR`, Art.21(2)(h) |
| 6.3 Awareness and training | `NIS2-HR` as an overlap | `NIS2-CH` as an overlap; `NIS2-HR` as related |
| 8.15 Logging | nothing directly | `NIS2-AS`, Art.21(2)(f), as related |
| 5.9 Inventory of assets | `NIS2-AS` | `NIS2-HR`, Art.21(2)(i), which names asset management |
| 5.12 Classification | `NIS2-AS` as an overlap | `NIS2-RM`, Art.21(2)(a), as related |
| 8.8 Technical vulnerabilities | `NIS2-CR` | `NIS2-SD`, Art.21(2)(e), which names vulnerability handling |
| 8.7 Malware | `NIS2-CR` | `NIS2-RM`, Art.21(2)(a), as related |

## How far the shipped figures move

Computed over the 1,673 shipped edges at depth 3, with version 3 of
`nis2-to-iso27001` on both sides, so the columns differ by the composition alone.

| Figure | Before | After |
|---|---|---|
| Trace findings, in all | 24,911 | 24,911 |
| … at Overlapping or stronger | 6,504 | 871 |
| Library-row comparisons (167 pairs with reach): reached | 21 | 21 |
| … partially reached | 1,625 | 498 |
| … review needed | 1,267 | 2,394 |
| … not reached | 2,061 | 2,061 |

Composition moves 1,127 requirements from "Partially reached" to "Review needed"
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
| NIS2 → ISO 27001 | 93 | 2 | 12 | 19 | 60 |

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
| `src/data/libraries/mappings/nis2-to-iso27001.yaml` | Version 3: three rows read as the library defines them |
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
- **Art.21(2)(f) reaches only 8.15, as related.** The controls closest to it, 5.35
  (independent review) and 5.36 (compliance with policies), have no row in the ISO 27001
  library, so a mapping set cannot name them: the importer drops such an entry, and
  `mapping-targets-exist` counts it. `coso-to-iso27001.yaml` records the same limit.
  Adding the two controls to the library is a change of its own, because a library
  version notifies tenants.
- **Inherited coverage of NIS2 is unchanged.** It has the same missing join, but it
  counts a tenant's controls, and this package leaves everything that counts coverage
  alone.

## Risk and rollback

Read-only code: no schema, permission or audit change. The visible risk is that fewer
rows read "Partially reached" than last week; that is the correction.

The mapping set is the one stored change. The next library sync imports version 3,
adds its seven new edges and retires the five it no longer names (`validTo` set, rows
kept), as `importMappingSet` does for any set. Rolling back is reverting the commits:
the sync after that imports version 2 again, revives its rows and retires version 3's.
Nothing needs undoing by hand.

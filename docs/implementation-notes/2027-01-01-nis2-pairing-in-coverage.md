# 2027-01-01 — Both of NIS2's representations count in inherited coverage

**Commit:** `feat(frameworks): count both of NIS2's representations in what a mapping reaches`

## Design

NIS2 is in the product twice. A workspace links its controls to the directive's articles (`Art.21(2)(a)`). Every mapping
to another framework is written against the library's twelve topics (`NIS2-RM`). The two share no code, so no mapping
reached anything beside coverage, and two panels said so.

On 31 December 2026 the owner decided that both shall count, and asked to see the production figures
first. On 1 January 2027 the owner
saw them and said yes, for all fifteen paired articles.

One rule, in `paired-requirement-reach.ts`:

- a mapping that starts at a library row starts at each article under it;
- a mapping that lands on a library row lands on each article under it;
- an article that is only part of its row composes its strength with that step, as the mapping reports do;
- two articles under one row are one route, and never each other's.

| Surface | How it follows |
|---|---|
| A framework's "Coverage from your other frameworks" | `inherited-requirement-coverage.ts`, the live loader |
| The Frameworks list's hint, and agent coverage | the same loader |
| Coverage on two dates | `pairedRequirementReach`, over the recorded links; it names the articles too |
| The evidence-gap panel | the same helpers, in the projection's mapping layer |
| Traceability and the comparison of two frameworks | unchanged: they joined the two already |

No MCP tool and no export reads inherited coverage.

**What does not move.** The coverage percentage, readiness, the Statement of Applicability and the framework tree.
Their code is not touched.

### The figures the owner read

`VM check` run 53061321609, 1 January 2027, six live workspaces, counts only.

| | Before | After |
|---|---|---|
| Workspaces where requirements change status | | 1 of 6 |
| Workspaces where only extra controls are listed beside requirements | | 1 of 6 |
| Workspaces with no change | | 4 of 6 |
| Requirements reached | 9 | 23 |
| of these, partly covered | 9 | 19 |
| Requirements with a control of their own | 133 | 133 |

The fourteen new ones are in one workspace and in other frameworks: ten partly covered, four review needed. No status
changes on NIS2's own page in any workspace. Counting only the ten articles that are all of a row gives the same figures. No read met its limit.

## Files

| File | Role |
|---|---|
| `src/app-layer/services/paired-requirement-reach.ts` | The rule, and the pure function coverage on two dates applies |
| `src/app-layer/services/paired-library-rows.ts` | Reads the library rows a framework's requirements stand under, one past the limit |
| `src/app-layer/services/inherited-requirement-coverage.ts`, `usecases/framework/inherited-coverage.ts` | The live report |
| `src/app-layer/services/coverage-over-time.ts`, `usecases/framework/coverage-history.ts` | Coverage on two dates |
| `src/app-layer/services/evidence-gap-projection.ts` | The evidence-gap panel's mapping layer |
| `src/components/frameworks/InheritedCoveragePanel.tsx`, `CoverageHistoryPanel.tsx` | Name the articles the controls are linked to |
| `unaligned-mappings.ts`, `UnalignedMappingsNotice.tsx` | Removed: nothing is left unfollowed |
| `deploy/vm-check/`, `vm-check.yml` | `nis-pairing-effect` removed: it has done its job |

## Decisions

- **A control on a library row is not an article's own control.** The rule the production check used called it one. Had the
  live report done so, its "own control" figure would have been higher than the percentage above it, and the requirement
  would have left the list of what is reached. So "own" stays what the percentage counts. Such a control starts the row's
  mappings into other frameworks, as it always did.
- **The pairing is not a join key.** Making the two codes one in `canonicalRequirementCode` would be shorter, and wrong:
  a control on Article 23(1) would count for Article 23(2), and the percentage would move.
- **One route, several articles.** Where two articles under one row hold controls, the route takes the strongest of them
  and lists each control once. A control on the row itself brings the mapping as it is written.
- **The panel names the articles.** The mapping names a topic the workspace never links anything to, so the line also
  says which articles its controls are on.
- **Two dates name what moved by which codes held controls.** Asking only whether any did would call a control added on the
  library row beside one on an article "the mapping changed", when both did. The line names the codes of either date.
- **The comparison of two frameworks is not touched.** It lists a control on a library row beside the article's own. It did
  so before, and it counts no coverage.
- **The reads are bounded as before.** The library rows are read one past the requirements' limit. A cut names itself.

### Where somebody could see less than before

- NIS2's own page now reads the library rows' mappings under the same limit of 2,000. If more than that ever land there, one
  written against an article could be the one cut. The page says so. The product ships sixteen today.
- The evidence-gap panel builds more steps for a mapping into NIS2. A workspace near its limit could read "incomplete"
  sooner. It never reads as no gap.
- The evidence-gap panel can turn from no gap to a gap. That is the rule: the gap was there and was not shown.
- The notice about mappings not followed is gone.

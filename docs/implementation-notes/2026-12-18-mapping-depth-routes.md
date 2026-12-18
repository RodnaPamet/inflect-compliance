# 2026-12-18 — The mapping walk's depth bound reaches the framework page

**Commit:** branch `claude/inflect-mapping-depth` (Refs #6495)

## Design

The mapping walk (`resolveMapping`, `services/mapping-resolution.ts`) stops at
`DEFAULT_MAX_DEPTH` (3) hops and, since #6464, reports `stats.depthLimited`
when a path it would report lies one hop past that. Two reports carry the
marker — the traceability report and the gap analysis
(`services/cross-framework-traceability.ts`) — and until now only tests read
them. The owner decided (18 December 2026) to expose both, each with the
marker shown.

```
framework page
 ├─ Requirements tab → requirement detail → "Traceability" → RequirementTraceabilitySheet
 │      GET …/frameworks/{key}?action=traceability&requirement={code}
 └─ Coverage tab → "Compare with another framework" → FrameworkComparePanel
        GET …/frameworks/{key}?action=gap-analysis&against={key}
                 │
                 ▼
 usecases/framework/mapping-reports.ts   (assertCanViewFrameworks first)
   traceRequirement / compareFrameworks
     1. runInGlobalContext: catalogue rows, the walk
        (getRequirementTraceability / performGapAnalysis)
     2. runInTenantContext: the tenant's controls on what the walk returned,
        across both representations of each target
        (comparison: through enrichWithTenantImplementations)
```

A requirement's traceability asks about EVERY other framework, so
`getRequirementTraceability` now takes an optional target: omitted, it walks
towards every catalogue key outside the source requirement's family
(`frameworkKeysOutsideFamily`) and `buildTraceabilityReport(trace, null)`
keeps every path but one back into that family. The walk's own framework
filter is that same key list, so its depth probe reports a cut only for a path
the report would show.

Each view shows `MappingReportCuts`: one `TruncationBanner` per read cut at
its bound (findings, 500; the compared framework's requirements, 2,000), and,
when `depthLimited`, a notice that the walk stopped at depth 3 and more
mappings may exist beyond it. The sentence lives beside the inherited-reach
cut tables in `src/lib/inherited-reach-cut-hints.ts`; the bounds, including
the depth the page names, in the client-safe `src/lib/mapping-report-bounds.ts`.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/framework/mapping-reports.ts` | New: `traceRequirement`, `compareFrameworks`, the cross-representation control read |
| `src/app-layer/usecases/framework/index.ts` | Exports them |
| `src/app-layer/usecases/gap-analysis.ts` | `getRequirementTraceability`'s target is optional (every other framework) |
| `src/app-layer/services/cross-framework-traceability.ts` | `frameworkKeysOutsideFamily`; `buildTraceabilityReport` takes a null target; `targetFrameworkKey: string \| null` |
| `src/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/route.ts` | The two GET actions, Zod-validated query |
| `src/lib/mapping-report-bounds.ts` | New: depth, finding and requirement bounds, the report cut union |
| `src/lib/inherited-reach-cut-hints.ts` | The depth sentence and the two report cuts' keys, beside the existing tables |
| `src/components/frameworks/MappingReportCuts.tsx` | New: the banners and the depth notice |
| `src/components/frameworks/RequirementTraceabilitySheet.tsx` | New: the Traceability sheet |
| `src/components/frameworks/FrameworkComparePanel.tsx` | New: "Compare with another framework" |
| `src/components/frameworks/FrameworkExplorer.tsx` | A "Traceability" button on the requirement detail when the page gives a handler |
| `src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/page.tsx` | Mounts the sheet and the panel |
| `messages/en.json`, `messages/bg.json` | `frameworks.detail.{mappingDepth,trace,compare}`, `panels.framework.traceability` |
| `docs/requirement-mapping-sets.md`, the framework page's help guide | The two surfaces described |
| `docs/reasoning/ROADMAP.md`, `docs/reasoning/Review.csv` | The parked item done; the stale "no page" lines corrected |

## Decisions

- **Same authorization as the route's other reads.** The framework route has no
  `requirePermission`; every read action's usecase calls
  `assertCanViewFrameworks` (the `frameworks.view` key, held by every built-in
  role, refused to a custom role without it and to an API key without
  `frameworks:read`). The two new usecases call it first, before any read, so
  the layer-2 authorization guard sees them the way it sees the others. No new
  permission key and no rule in `route-permissions.ts`: the route is not a
  privileged root.
- **Two contexts, never one.** The walks read only catalogue rows (frameworks,
  requirements, mappings), which carry no tenant, and they run in
  `runInGlobalContext` as the gap-analysis usecase always did. The tenant's
  controls are a separate, later read in `runInTenantContext`, filtered by
  `tenantId` and RLS, over exactly the requirement ids the walk returned.
  Running the walk inside the tenant transaction would hold it for one query
  per node visited.
- **Controls across representations.** A mapping lands on one row (usually the
  library one); a tenant may have linked its controls to the seeded twin.
  The control read collapses (family, canonical code) for every target in
  three queries, none in a loop, as `framework-representation-aliases.ts` does
  for one framework. The traceability walk also starts from every
  representation of the requirement, because a mapping authored against the
  library row is invisible from the seeded one. The comparison walks from the
  framework's own rows only, as `performGapAnalysis` always has; recorded as a
  remaining risk rather than changed here.
- **The depth notice is not a `TruncationBanner`.** That banner leads with "the
  first N results"; a walk cut at a depth cut no row count. The notice names
  the depth the report says it used (`maxDepth`), and the page's constant is
  held equal to `DEFAULT_MAX_DEPTH` by a test, so the page never names a depth
  the walk did not stop at.
- **No percentage on the comparison.** `performGapAnalysis` computes coverage
  percentages; the view shows counts only, led by what the other framework
  adds. A comparison over no requirements reads as "Nothing to compare", and a
  trace that found nothing as "Nothing to trace": neither is a clean 100%.
- **A framework compared with itself is refused.** The same framework, or its
  other representation, is a 400 (`SAME_FRAMEWORK`): both sides would be one
  obligation set and every requirement would read as reached. The picker
  already leaves this framework out, and the list hides reference twins.
- **Bounds stated, not inferred.** The traceability report keeps its 500
  strongest findings and says when more were found; the comparison reports on
  the first 2,000 of the compared framework's requirements (by code) and says
  so when it has more, from a count rather than a capped read.
- **OpenAPI.** The framework route is one of the auto-registered stub
  operations (`x-stub`): the spec lists the path and method, not its `action`
  variants, and the route's methods did not change, so the published spec does
  not move. Promoting the route to a full entry is the curated critical set's
  decision, not this change's.

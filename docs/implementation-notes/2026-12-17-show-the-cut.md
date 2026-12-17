# 2026-12-17 — Show the cut: inherited-coverage banners and the resolver's depth bound

**Commit:** see the pull request for `claude/inflect-show-cut` (follows #6381; Refs the reasoning review, findings C4 and F4).

## Design

#6381 made the 2,000-edge mapping read report `truncated` and carried the flag
through every consumer, but nothing showed it. This change puts it in front of
the reader wherever a figure built from the read is on screen, and gives the
other bounded read in the same area, the multi-hop mapping resolver, a flag of
its own.

**Pages.** Each uses the existing `<TruncationBanner>` with
`cap={MAPPING_EDGE_CAP}` and a page-specific hint saying which figures may be
low:

| Surface | Reads | Shows the banner when |
| --- | --- | --- |
| Frameworks list | `summariseInheritedReach(…).truncated`, passed from `page.tsx` as `inheritedTruncated` | the hint was built from a cut read |
| Agent → Coverage tab | the per-agent report's `truncated` | the mapping-edge read behind its inherited routes was cut |
| Agent reports → ASI coverage | `body.mappingEdgesTruncated` | the mapping edges were cut |
| Framework → Coverage tab | `computeInheritedCoverage(…).truncated` | already shown before this change (`inherited-coverage-truncated` notice) |

The tenant agent risk matrix (`computeTenantAgentRiskCoverage`) has no view of
its own; it reaches a reader only through the ASI report, which now shows it.

**The ASI report's two bounds.** Its envelope's `truncated` was the OR of the
agent row cap and the mapping-edge cut, and the page answered it with one
sentence about "the most recent rows" — wrong for the mapping cut. The body now
carries both, `agentsTruncated` and `mappingEdgesTruncated`; the page shows the
row-cap notice for the first and the inherited banner for the second, and the
filed pack document (`src/lib/agentic/pack-document.ts`) does the same in text.
The envelope's `truncated` is unchanged, so every other reader of it still sees
"something was cut".

**The resolver.** `resolveMapping`'s BFS skips any node at `maxDepth` without
expanding it, so a result could not tell "nothing lies beyond" from "the bound
stopped the walk". The loop now keeps those nodes, and after it one batch probes
their edges through the same `MappingEdgeLoader`, one call a node as the loop
makes them. `stats.depthLimited` is true when an edge passes the tests the loop
applies before reporting a path: the target is not already reached, the
extended path keeps `minStrength`, and the target framework is in
`targetFrameworkKeys`. A walk that never reached the bound makes no extra call.
`buildTraceabilityReport` copies it to `TraceabilityReport.depthLimited`, and
`analyzeGaps` sets `GapAnalysisResult.depthLimited` when any source's walk was
limited (`enrichWithTenantImplementations` spreads it through).

## Files

| File | Role |
| --- | --- |
| `src/lib/mapping-edge-cap.ts` | The constant, in a module with no imports, so client pages can name it |
| `src/app-layer/services/inherited-requirement-coverage.ts` | Imports and re-exports the constant (existing importers unchanged) |
| `src/app/t/[tenantSlug]/(app)/frameworks/page.tsx`, `FrameworksClient.tsx` | Pass and render `inheritedTruncated` |
| `src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/CoverageTab.tsx` | Banner above the summary and the groups |
| `src/app-layer/usecases/agent-governance-reports.ts` | ASI body gains `agentsTruncated`, `mappingEdgesTruncated` |
| `src/app/t/[tenantSlug]/(app)/agents/reports/ReportsClient.tsx` | Row-cap notice and inherited banner, each on its own bound |
| `src/lib/agentic/pack-document.ts` | The same distinction in the filed document |
| `src/app-layer/services/mapping-resolution.ts` | `stats.depthLimited` and the probe |
| `src/app-layer/services/cross-framework-traceability.ts` | `depthLimited` on the traceability report and the gap analysis |
| `messages/en.json`, `messages/bg.json` | `frameworks.list.inheritedTruncated`, `admin.agentDetail.coverage.inheritedTruncated`, `agents.reports.asiInheritedTruncated` |

## Decisions

- **The constant moved, not copied.** A client component importing the service
  would pull a Prisma-reaching module's graph into the bundle; a second literal
  `2000` would drift. The service re-exports it, so `evidence-gap-projection.ts`
  and the integration test keep their import.
- **A failed summary read shows no banner.** The page's `.catch` already returns
  an empty `reach`, so no hint is on screen and there is no figure a banner
  could qualify. The comment on the `.catch` says so, so "no banner" is never
  read as "the hints are complete".
- **The banner's lead names the 2,000 cap even where another cap fired.** On the
  Frameworks list the flag also covers the 2,000-requirement cap and the
  12-framework candidate cap; the hint says "part of the mappings between
  frameworks" rather than naming one. Splitting the summary's flag by cause
  would be a wider change than the owner asked for.
- **One hop, no further.** The probe answers "is a reportable path at
  `maxDepth + 1`", not "is anything reportable beyond". With a framework filter
  a hop to another framework can lead deeper to a target; the flag's docblock
  says it does not claim otherwise. Probing further would be the walk without a
  bound.
- **`minStrength` over the extended path.** A node at the bound was enqueued
  only with a path at or above the minimum, so by the weakest-link rule this is
  the probed edge's own strength against it; the path is extended anyway so the
  test reads as the loop's. A unit test that tried to tell the two apart could
  not fail, and was replaced with a positive control.
- **`depthLimited` is optional on the report types.** It is always set by the
  builders, but optional so a hand-built report still type-checks. No route
  returns a traceability report or a gap analysis today, so no page shows it and
  no OpenAPI shape changed.

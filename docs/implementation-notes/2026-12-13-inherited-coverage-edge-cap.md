# 2026-12-13 — Inherited coverage: the 2,000-edge cap, its clock and its flag

**Commit:** see the pull request for `claude/inflect-edge-cap` (Refs the reasoning review, finding C4 / F4).

## Design

`loadInheritedCoverage` (`src/app-layer/services/inherited-requirement-coverage.ts`)
reads the cross-framework mapping edges that land on a call's targets, at most
`MAPPING_EDGE_CAP` (2,000) of them, one past the cap so the cut is a fact it holds
(`truncated`). The reasoning review (docs/reasoning/REVIEW.md, C4 and its
correction) found the read already deterministic and already reported, and named
what was left:

1. **The clock.** `now` was a `new Date()` inside the read, so the temporal
   window (`validTo IS NULL OR validTo > now`) could only be judged at the call's
   own instant. It is now an optional last parameter, defaulting to `new Date()`,
   as `EvidenceGapRepository.listMappingsFromSources` already takes one.
   `computeInheritedCoverage(ctx, key, { now })`, `summariseInheritedReach(ctx,
   coverages, { now })`, `computeAgentRiskCoverage(ctx, agentId, { now })` and
   `computeTenantAgentRiskCoverage(ctx, { take, now })` thread it.
   `summariseInheritedReach` resolves one instant and hands it to every
   candidate framework, so the hints of one render share a moment.
2. **The order.** `orderBy: { id: 'asc' }` is written on the read. Prisma 7
   already sends `ORDER BY "id" ASC` for a `take` with no order, so no result
   changes; the cut's determinism is now readable in the source. The one-past
   probe stays.
3. **The dropped flag.** Two consumers read the result and dropped `truncated`:
   - `summariseInheritedReach` ignored each counted framework's
     `report.truncated`. Its `truncated` is now "the candidate cap cut a
     framework, OR a counted framework's own report was cut".
   - `buildCoverageReports` (`usecases/agent-coverage.ts`) ignored
     `inherited.truncated`. `AgentRiskCoverageReport` and
     `TenantAgentRiskCoverage` gain `truncated: boolean` (additive on the wire),
     and the ASI coverage report in the governance pack folds it into its
     envelope's `truncated` ("a `take:` bound cut rows out of the population").
4. **A stale comment.** `EvidenceGapRepository`'s header said the edge read
   "keeps an arbitrary subset". It now says what the correction found.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/inherited-requirement-coverage.ts` | `now` parameter, explicit `orderBy`, flag documented |
| `src/app-layer/usecases/framework/inherited-coverage.ts` | threads `now`; the hint carries a cut report's flag |
| `src/app-layer/usecases/agent-coverage.ts` | threads `now`; `truncated` on per-agent and tenant results |
| `src/app-layer/usecases/agent-governance-reports.ts` | the ASI report's envelope carries the edge cut |
| `src/app-layer/repositories/EvidenceGapRepository.ts` | header corrected |
| `tests/integration/inherited-coverage-edge-cap.test.ts` | 2,001 edges into one requirement; every consumer; the clock |

## Decisions

- **No UI.** The Frameworks page (`frameworks/page.tsx`) reads only
  `summariseInheritedReach(...).reach`; `FrameworksClient` takes no truncation
  prop, so the hint's marker is not shown today. The agent Coverage tab declares
  its own response interface without `truncated`. Both are reported in the pull
  request rather than built here: the scope was the server-side flag.
- **No OpenAPI change.** The per-agent coverage route
  (`admin/agents/[agentId]/coverage`) is not registered in the spec, and the
  added field is additive.
- **`truncated` is required on the server types**, not optional: every
  construction is in `agent-coverage.ts`, and a required field cannot be
  forgotten by a new branch.
- **The mapping BFS** (`services/mapping-resolution.ts`, review finding F4: a
  depth bound reached with no marker) is a separate follow-up and is untouched.

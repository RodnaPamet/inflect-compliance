# Inflect · evidence-gap projection roadmap (reviewed)

> **Status: living design** — reviewed adversarially on 13 December 2026 against `b004f9de7f` (the plan was written
> against `49bfc63303`; no cited coverage, evidence or mapping code moved between the two). Supersedes the unreviewed
> "Tensor Logic implementation roadmap". Findings: [REVIEW.md](REVIEW.md), section "Inflect". Gate results: [Review.csv](Review.csv).

## Current state (true today)

- **Requirement coverage is link existence.** `DIRECT` when a non-deleted control links the requirement; inherited
  routes give `PARTIALLY_COVERED` (an INTERSECT-or-stronger mapping, capped below COVERED) or `REVIEW_NEEDED`
  (RELATED only); otherwise `NOT_COVERED` (`src/app-layer/usecases/framework/inherited-coverage.ts:49-57,107-111`).
  `coveragePercent` is mapped requirements over total (`src/app-layer/usecases/framework/coverage.ts:127`). Evidence
  plays no part in either.
- **"Approved and current" evidence** is APPROVED, not archived, not deleted, `expiredAt` null or later than `now`
  (`src/lib/compliance/coverage-evidence.ts:33-56`). `expiredAt` is written by the retention sweep
  (`src/app-layer/jobs/retention.ts:38-78`); the future dates `retentionUntil` and `nextReviewDate` are not read by
  this predicate. `evidenceFreshnessBucket` (`src/lib/evidence-review-currency.ts:105-133`) is a second definition.
- **Bounded reads.** Inherited coverage reads at most 2,000 mapping edges (`MAPPING_EDGE_CAP`, declared in
  `src/lib/mapping-edge-cap.ts` and applied in `src/app-layer/services/inherited-requirement-coverage.ts`), one past
  the cap, and reports `truncated`; the read orders by `id` explicitly and judges its temporal window at a `now` the
  caller may pass (default: the call's clock). Every consumer carries the cut: the Frameworks list hint
  (`summariseInheritedReach`), per-agent and tenant agent coverage, and the ASI governance report
  (`docs/implementation-notes/2026-12-13-inherited-coverage-edge-cap.md`), and every page that shows those figures
  says so when it fires (`docs/implementation-notes/2026-12-17-show-the-cut.md`). The multi-hop resolver
  (`src/app-layer/services/mapping-resolution.ts`) stops at its depth bound and reports `stats.depthLimited` when a
  reportable path lies one hop past it; the traceability report and the gap analysis carry it as `depthLimited`.
- **No history.** Evidence↔control links are hard-deleted; mapping strength is overwritten in place by the importer;
  mapping-set versions are labels, not snapshots. A past state cannot be reconstructed.
- **Overlapping features.** Evidence expiry monitor (30/7/1-day windows, accepts `now`), retention notifications,
  the readiness report's `missingEvidence`, control health's freshness gate.
- **Not built.** ERP books, VAT ledger, payroll D1/D6, SAF-T, CRM handoff, audit snapshot receiver. No generic
  feature-flag table.
- **The F0′ / F1′ projection has one reader: the F2 evidence-gap panel.** `projectEvidenceGaps`
  (`src/app-layer/services/evidence-gap-projection.ts`) and the `reach` operation it is built on
  (`src/app-layer/services/reach.ts`) are read by `getFrameworkEvidenceGaps`
  (`src/app-layer/usecases/framework/evidence-gaps.ts`) alone, behind a per-tenant switch that is off by default
  and for admins only; nothing on a coverage path calls them. Fixtures and measurements: `tests/integration/evidence-gap-projection.test.ts`, `tests/unit/reach.test.ts`;
  results per gate in [Review.csv](Review.csv); design in
  `docs/implementation-notes/2026-12-13-evidence-gap-projection.md`. One correction to the design below, found by the
  oracle: an item whose `retentionUntil` equals the horizon still qualifies there, because the sweep's comparison is
  strict (`retentionUntil < now`), so the projection's rule is "not swept by B", not "`retentionUntil` after B".

## Roadmap (future direction)

### Design

A read-only, forward projection: for a tenant and a horizon of N days, which controls hold at least one qualifying
evidence item **now** and none at **now + N**, given that the retention sweep archives an item once its
`retentionUntil` has passed. Join those controls to requirements directly and through ONE inherited-coverage read used
for both instants. Every result carries its witness (evidence → control → requirement, plus the mapping edge for an
inherited route) and a completeness flag. It is labelled **evidence gap**, never coverage, and changes no coverage row,
status or percentage.

The reusable operation under test: `reach(sources, layers, cap) → { reached, witnesses, truncated }` — a join of typed
ids across layers, existence-thresholded after each layer, reading one past every cap, refusing an empty population.

### F0′ · Freeze fixtures (first decision)

Synthetic tenants in an integration test: evidence approved / unapproved / archived / soft-deleted / with
`retentionUntil` before, exactly at and after the horizon; a control with two items of which one expires; direct links,
inherited routes of each strength, related-only routes, a retired mapping, records of another tenant. Record today's
coverage outputs; they must not move.

**Pass** · expected outputs reviewed and committed; existing coverage numbers unchanged; missing authority fails closed.

### F1′ · Compute the projection (first decision)

`projectEvidenceGaps(ctx, { horizonDays })` in `src/app-layer/services/`, read through repositories inside the tenant
context, no route, no UI, no schema change. The generic `reach` lives beside it.

**Measured, counted** ·
- *Correctness:* zero mismatches against an oracle that runs the real sweep (`runEvidenceRetentionSweep({ now: B })`)
  and then the readiness report's `missingEvidence` at B, on the same database.
- *Benefit:* reviewer noise — evidence-level items the expiry monitor reports for the window, against controls that
  actually lose their last support and the requirements they reach.
- *Completeness:* a fixture past the edge cap reports `truncated: true`; a truncated read never yields a loss.
- *Prevalence:* the share of fixture tenants with any last-support loss in the window (development statistic only).
- No timed gate.

**Rollback** · delete the service and the F2 panel, its one reader (the switch off first).

### Done

- **Deterministic edge cap** (done 13 December 2026, owner-approved scope). The 2,000-edge read already orders by id
  under Prisma 7 and reported `truncated`; what changed is that the order is written in the source, the clock is a
  parameter (`now`, default the call's own), and the two consumers that dropped the flag carry it: the Frameworks
  list hint and agent coverage (per agent, tenant matrix, ASI report). No coverage figure changes.
- **Show the cut** (done 17 December 2026). The flag reaches the reader: the Frameworks list shows a banner when the
  hint was built from a cut read, the agent Coverage tab when its mapping-edge read was cut, and the ASI report on
  the agent reports page names which bound fired (the agent row cap or the mapping edges), in the page and in the
  filed pack document. The framework Coverage tab's inherited panel already said so. The mapping BFS's depth bound
  (finding F4) now reports `stats.depthLimited` from one batched probe of the nodes at the bound, carried into the
  traceability report and the gap analysis; no page renders those two results yet, so nothing shows it.
- **Name the bound** (done 18 December 2026, #6464). The Frameworks list's hint carries `truncatedBy` beside
  `truncated` — `MAPPING_EDGES`, `REQUIREMENTS` or `CANDIDATE_FRAMEWORKS`, each once — and the page shows one banner
  per bound that fired, with that bound's own limit (2,000 edges, 2,000 requirements, 12 frameworks) and sentence
  (`src/lib/inherited-reach-bounds.ts`). A payload without it still shows the general banner.

- **F2 · evidence-gap panel** (done 18 December 2026; owner decisions of the same day). "Evidence gap" is stated
  beside coverage as an advisory policy; "current" is the coverage predicate (`isCoverageQualifyingEvidence`, the
  one the projection already uses), not the freshness bucket; the horizon is 30 days; the panel is read-only, on
  a framework's Coverage tab beside the inherited panel, for admins only (`admin.view`), behind a per-tenant switch
  that is off by default (`TenantSecuritySettings.evidenceGapPanelEnabled`, set on Admin → Security, audited with
  both values). `GET /api/t/{slug}/frameworks/{key}/evidence-gaps` narrows `projectEvidenceGaps` to the framework's
  family and answers `{ enabled: false }` (nothing computed) while the switch is off; otherwise INCOMPLETE (a read
  was cut: the banner, no claim), NOT_ASSESSED (no current evidence in the workspace, or none on this framework),
  NO_GAPS or GAPS with witnesses. No coverage figure changes.
  (`docs/implementation-notes/2026-12-18-evidence-gap-panel.md`.)

### Parked behind owner decisions

- **Historical comparison (past A).** Needs history for links and mapping strength — a schema decision.
- **F2 · reviewer-time study.** The panel is built (Done, above); whether it saves review work is not measured.
  That needs real reviewers on real tenants, counted in tasks and classifications, not minutes alone.

### Blocked

F3 (Audit), F4 (ERP and Bulgarian filings), F5 (CRM handoff), F6 (per-module release): the modules they read do not
exist. Re-plan when Business phases P03–P26 and the audit snapshot receiver land.

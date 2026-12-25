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
  Both reach the framework page and say so when it fires: a requirement's Traceability sheet
  (`?action=traceability&requirement=<code>`) and "Compare with another framework" on the Coverage tab
  (`?action=gap-analysis&against=<key>`), through `src/app-layer/usecases/framework/mapping-reports.ts`.
- **Each cut is named where it is shown.** The Frameworks list and a framework's Coverage tab panel ("Coverage from
  your other frameworks") both read `truncatedBy` and show one banner per bound that fired, with that bound's own
  limit; the cause → sentence tables for both live in `src/lib/inherited-reach-cut-hints.ts`. A panel report that is
  cut but names no cause keeps the plain lower-bound notice, which states no limit. A banner over a count says that a
  read stopped at its limit, never "showing the first N results": the number is of mappings, requirements or
  frameworks read, not of anything listed. Each of the three bounds is tested over real rows
  (`tests/integration/inherited-coverage-edge-cap.test.ts`).
- **NIS2's mappings are named, not followed, beside coverage.** NIS2's two catalogue representations share no
  requirement code, so inherited coverage and the evidence-gap panel reach nothing through its mappings. Both say so
  (`src/app-layer/services/unaligned-mappings.ts`). Counting them would change inherited figures, which is the owner's
  decision; the mapping reports, which count nothing, already join the two.
- **No history.** Evidence↔control links are hard-deleted; mapping strength is overwritten in place by the importer;
  mapping-set versions are labels, not snapshots. A past state cannot be reconstructed.
- **Overlapping features.** Evidence expiry monitor (30/7/1-day windows, accepts `now`), retention notifications,
  the readiness report's `missingEvidence`, control health's freshness gate.
- **Not built.** ERP books, VAT ledger, payroll D1/D6, SAF-T, the audit snapshot receiver, an audit engagement
  model, the CRM-only release (P13). No generic feature-flag table. The CRM side of the invoice handoff IS built
  (Business P06–P07, `prisma/schema/crm.prisma`); see F5 below.
- **The F0′ / F1′ projection has one reader: the F2 evidence-gap panel.** `projectEvidenceGaps`
  (`src/app-layer/services/evidence-gap-projection.ts`) and the `reach` operation it is built on
  (`src/app-layer/services/reach.ts`) are read by `getFrameworkEvidenceGaps`
  (`src/app-layer/usecases/framework/evidence-gaps.ts`) alone, behind a per-tenant switch that is off by default
  and for admins only; nothing on a coverage path calls them. Fixtures and measurements: `tests/integration/evidence-gap-projection.test.ts`, `tests/unit/reach.test.ts`;
  results per gate in [Review.csv](Review.csv); design in
  `docs/implementation-notes/2026-12-13-evidence-gap-projection.md`. One correction to the design below, found by the
  oracle: an item whose `retentionUntil` equals the horizon still qualifies there, because the sweep's comparison is
  strict (`retentionUntil < now`), so the projection's rule is "not swept by B", not "`retentionUntil` after B". A
  second correction, 24 December 2026: retention is not the only sweep. The stale-review sweep takes an approved item
  out of coverage once its review date passes, so the projection carries those controls as a second class, `reviewDue`.
- **What the panel lists, and in which order.** A requirement with a control of its own that keeps its evidence is not
  listed as reached through a mapping; one whose own control loses evidence is, with how many others keep theirs or
  only until a review. `impact` is FULL when no other linked control that holds evidence keeps it, and never for a
  mapped requirement. FULL comes before PARTIAL, linked before mapped, the soonest lapse first, then the code. The
  mapping named is the strongest that reaches the requirement, then the lowest id. Requirements of packs the workspace
  did not choose are left out, as the coverage figure leaves them out.
- **No source revision is carried, and here is why.** The original plan asked for one on each result, to be checked
  before use. Nothing here is stored: each request works the answer out from the rows as they stand, asks permission
  afresh, and carries the instant it was worked out (`now`), which the panel shows. The links open the control and the
  evidence themselves, which authorize again. A page left open can still show an older answer until its next refresh,
  under its date. A marker would be needed the day an answer is stored or acted on by a job.
- **Each answer is counted and timed**: `evidence_gap.report.count` and `evidence_gap.report.duration`, by outcome
  alone (`src/lib/observability/metrics.ts`). No tenant or framework is a label.

## Review and hardening (24 December 2026)

Everything this roadmap shipped was reviewed on 24 December 2026, each finding checked by a second reviewer against
the code. The findings were fixed in three packages: F1 the framework comparison, F2 the evidence-gap panel, F3 the
invoice evidence chain. One row below is one defect; findings that described the same defect are merged. "Fixed"
means the code changed and a test that failed before the change passes; for the two documentation rows, F2-9 and F3-5,
that the text was corrected. The gate rows are in
[Review.csv](Review.csv), and the reasons are in the package's note:
`docs/implementation-notes/2026-12-24-framework-comparison-hardening.md`,
`docs/implementation-notes/2026-12-24-evidence-gap-panel-hardening.md` and
`docs/implementation-notes/2026-12-24-invoice-evidence-chain-hardening.md`.

| # | What was wrong | Status | Package |
|---|---|---|---|
| F1-1 | "Compare with another framework" reported nothing reached from ISO 27001, SOC 2 and twelve more, because it walked only from the row a user can open and the mappings hang off the library row. | Fixed | F1 |
| F1-2 | NIS2's two rows share no code, so its Traceability sheet and any comparison with it said no mapping existed. | Fixed for the two reports; coverage unchanged | F1 |
| F1-3 | A chain of overlapping mappings was reported as an overlap, so "Partially reached" was too high. | Fixed (owner decision: such a chain reads Related) | F1 |
| F1-4 | One comparison made up to several hundred reads, more at once than the connection pool holds, and ran again on window focus. | Fixed: at most four reads | F1 |
| F1-5 | The notice for a cut mapping read called every count a lower bound, though "Not reached" is then too high. | Fixed | F1 |
| F1-6 | A failed inherited-coverage calculation on the Frameworks list left no log line and no notice. | Fixed | F1 |
| F1-7 | "Broader" and "Narrower" on the Traceability sheet described the wrong requirement. | Fixed | F1 |
| F1-8 | The framework picker span for ever when its list failed to load. | Fixed | F1 |
| F1-9 | The NIS2 to ISO 27001 mapping read three codes against the library's meaning (found while fixing F1-2). | Fixed: mapping version 3 | F1 |
| F2-1 | "No evidence gap" was claimed for controls whose last evidence the stale-review sweep would take out of coverage inside the 30 days. | Fixed (owner decision: a "Needs re-review" list) | F2 |
| F2-2 | A requirement was listed and counted twice when its framework exists in two rows. | Fixed | F2 |
| F2-3 | A cut read said "Showing the first 5,000 results" over an empty panel. | Fixed | F2 |
| F2-4 | The Bulgarian text for a cut read could be read as "no gap was recorded". | Fixed | F2 |
| F2-5 | Controls marked not applicable were reported as gaps, and could turn "Not assessed" into "No evidence gap". | Fixed (owner decision: left out per framework) | F2 |
| F2-6 | With the switch off, admins still saw a loading card, or an error card; a failed refresh replaced good data. | Fixed | F2 |
| F2-7 | A workspace with more than 5,000 approved evidence items never gets an answer, and nothing told an operator. | Partly: the log says so; the limit stands until it is met | F2 |
| F2-8 | Long control names ran off a 360 px screen in three panels. | Fixed | F2 |
| F2-9 | The help site mentioned neither the panel nor its switch. | Fixed | F2 |
| F2-10 | The first wording of the re-review list offered a new review as a remedy, which moves no date (found while fixing F2-1). | Fixed; whether an approval should move the review date is the owner's to decide | F2 |
| F3-1 | More than 200 entries under way hid every gap on the evidence chain sheet, those with a complete read included. | Fixed | F3 |
| F3-2 | An entry whose invoice was refused or never sent, and never tried again, was no gap. | Fixed (owner decision: a gap after 14 days) | F3 |
| F3-3 | A failed refresh kept the earlier verdict on screen with no error and no time. | Fixed | F3 |
| F3-4 | Reopening the sheet after settling an entry showed the earlier list, labelled "Read now". | Fixed | F3 |
| F3-5 | The F6 text below said only the F2 slice had everything it reads, and left out the module release controls. | Fixed | F3 |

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

**Measured again, 24 December 2026** ·
- *Correctness over varied tenants:* `tests/integration/evidence-gap-random-tenants.test.ts` builds seeded random
  tenants, with dates drawn from the exact edges as often as from the days between, and compares the projection with
  the two real sweeps and the readiness report, and with one SQL statement written without `reach`. 20 development
  seeds: 123 controls, 20 losses, 6 due for review, 0 mismatches. 40 held-out seeds, fixed before their first run: 306
  controls, 64 losses, 22 due for review, 0 mismatches.
- *The 60 development and 120 held-out review questions of the original plan are dropped.* No such set was ever
  written. A question answered by hand tests one author's reading of the rule; the sweeps and the readiness report
  are the rule. The seeded tenants above take their place, with a held-out range of their own. This was a decision
  of the engineering side; the owner has not been asked to accept it.
- *`reach` against a plain semi-join:* the SQL statement gives the same classes and the same requirements. On cost it
  is ahead: one read a tenant against about four, and 428 rows against 1,829 over the 60 tenants. (An earlier count
  took in every framework in the test database, which varies with what other suites leave there. The projection does read the whole framework
  catalogue when a control is affected; only the four frameworks each set creates are counted here.) `reach` is kept
  because that statement carries no witness, no cause, no choice of the strongest mapping and no named cut, which is
  what the panel shows, and because the code spellings of a framework's two representations are reconciled in
  TypeScript, by the same functions coverage uses. The panel is one admin-only read. If the evidence-gap metrics show
  it slow, or INCOMPLETE on a real tenant, the semi-join is the first thing to try.
- *Prevalence on production is not known.* The `VM check` workflow has a counts-only check for it,
  `evidence-gap-prevalence`; it had not been run when this was written.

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
  traceability report and the gap analysis; both now reach a page and show it (Done, below: "Show the depth
  bound").
- **Name the bound** (done 18 December 2026, #6464). The Frameworks list's hint carries `truncatedBy` beside
  `truncated` — `MAPPING_EDGES`, `REQUIREMENTS` or `CANDIDATE_FRAMEWORKS`, each once — and the page shows one banner
  per bound that fired, with that bound's own limit (2,000 edges, 2,000 requirements, 12 frameworks) and sentence
  (`src/lib/inherited-reach-bounds.ts`). A payload without it still shows the general banner.
- **Name the bound on the Coverage tab** (done 18 December 2026). The framework Coverage tab's inherited panel read
  `truncated` only and showed one generic notice although its report already carried `truncatedBy`. It now shows one
  banner per cut (`MAPPING_EDGES`, `REQUIREMENTS`; a single report cannot carry the list's candidate cap), each with
  that bound's limit and its own sentence about the requirements listed; a cut report with no cause keeps the plain
  notice. The cause → message-key tables of the list and the panel moved into one module,
  `src/lib/inherited-reach-cut-hints.ts`, typed over the cause unions
  (`docs/implementation-notes/2026-12-18-inherited-panel-cut-and-f-replan.md`).

- **F2 · evidence-gap panel** (done 18 December 2026; owner decisions of the same day). "Evidence gap" is stated
  beside coverage as an advisory policy; "current" is the coverage predicate (`isCoverageQualifyingEvidence`, the
  one the projection already uses), not the freshness bucket; the horizon is 30 days; the panel is read-only, on
  a framework's Coverage tab beside the inherited panel, for admins only (`admin.view`), behind a per-tenant switch
  that is off by default (`TenantSecuritySettings.evidenceGapPanelEnabled`, set on Admin → Security, audited with
  both values). `GET /api/t/{slug}/frameworks/{key}/evidence-gaps` narrows `projectEvidenceGaps` to the framework's
  own requirements, one row an obligation, and answers `{ enabled: false }` (nothing computed) while the switch is
  off; otherwise INCOMPLETE (a read was cut: "Not assessed", a warning in the log, no claim), NOT_ASSESSED (no current
  evidence in the workspace, or none on an applicable control of this framework), NO_GAPS, GAPS with witnesses, or
  REVIEW_DUE. No coverage figure changes. Hardened on 24 December 2026 (owner decisions of the same day): evidence
  the stale-review sweep will take out of coverage inside the window is a list of its own, `reviewDue`, which NO_GAPS
  needs empty, and a control marked not applicable is left out, per framework. Completed later the same day: direct
  precedence, the order and `impact`, the strongest mapping, pack scope, the assessed date, links to each evidence
  item, the metrics, and the scenarios the first two passes left out (a retired requirement, a revoked evidence link,
  access or a mapping changed while the page is open, the switch turned off and on again, a person in two
  organizations, every module profile, an API key).
  (`docs/implementation-notes/2026-12-18-evidence-gap-panel.md`,
  `docs/implementation-notes/2026-12-24-evidence-gap-panel-hardening.md`,
  `docs/implementation-notes/2026-12-24-evidence-gap-completion.md`.)

- **Show the depth bound** (done 18 December 2026; owner decision of the same day: expose both reports that carry
  the marker). Two actions on the framework route, each behind the framework read policy: `?action=traceability
  &requirement=<code>` (where a requirement leads in every other framework, walked from both representations of
  it, at most 500 findings) and `?action=gap-analysis&against=<key>` (what another framework adds, at most 2,000 of
  its requirements). The walks run in the global context on catalogue rows; the tenant's controls on what they
  return are read afterwards in the tenant's own context, across both representations of each target. The page
  shows them as a requirement's Traceability sheet and a "Compare with another framework" panel on the Coverage
  tab; each names a cut read with its bound and, when `depthLimited`, says the walk stopped at depth 3 and more
  mappings may exist beyond it. An empty result reads as nothing to trace or compare, never as a percentage
  (`docs/implementation-notes/2026-12-18-mapping-depth-routes.md`).

### Parked behind owner decisions

- **Historical comparison (past A).** Needs history for links and mapping strength — a schema decision.
- **F2 · reviewer-time study.** The panel is built (Done, above); whether it saves review work is not measured.
  That needs real reviewers on real tenants, counted in tasks and classifications, not minutes alone.

### F3–F6 re-plan (18 December 2026)

Re-planned per phase against `origin/main` on 18 December 2026. The single "blocked" line this replaces held all four
behind Business P03–P26 and the audit snapshot receiver; that was true of F3 and F4 and no longer of F5 or F6.

#### F3 · Audit — still blocked

- **Built.** Infleqt Audit phases 0–4: the edition gates, the CLIENT role and its namespace, evidence requests
  (`src/app-layer/usecases/audit-evidence-requests.ts`), external auditor grants, and workpapers written by the
  registered auditor agent; the models are in `prisma/schema/audit-workflow.prisma`.
- **Missing.** The audit snapshot receiver (Audit roadmap Phase 6, client data intake,
  `docs/infleqt-audit-roadmap.md`), stock count against book (Phase 7), and an engagement model with a released
  manifest. The cross-module snapshot contract exists only as prose (`docs/inflect-business/module-contracts.md`, D7
  and D8).
- **Re-plan trigger.** Audit Phase 6 lands with a snapshot model and its contract in code.

#### F4 · ERP and Bulgarian filings — still blocked

- **Built.** Only the P01.3 preview: `src/app-layer/usecases/erp/{access,accounting-preview,preview-fixtures}.ts` and
  `src/lib/modules/erp/manifest.ts`.
- **Missing.** Every model it would read: there is no `erp*.prisma`, no ledger, VAT, SAF-T, payroll, D1/D6 or bank
  model. Business P14–P26 have not started.
- **Re-plan trigger.** The first ERP schema file with a ledger lands.

#### F5 · CRM handoff — mostly unblocked

- **Built.** Business P06–P07 in `prisma/schema/crm.prisma`: `CrmInvoiceIntent` (with `CrmInvoiceIntentEvent`),
  `CrmInvoiceHandoffBatch` / `CrmInvoiceHandoffRow`, `CrmInvoiceLink`, `CrmInvoiceAttempt`,
  `CrmInvoiceBalanceObservation`, `CrmInvoiceStatusFact` and `CrmAccountingConnection`, with the usecases under
  `src/app-layer/usecases/crm/invoice-*.ts`.
- **Missing.** P13 (the CRM-only release on external books) and the ERP side of the status message, which D8
  describes in prose only.
- **First gate (built 18 December 2026, owner's go-ahead the same day).** A read-only "Evidence chain" sheet on the
  CRM finance page, for finance reviewers only (`crm.finance_review`, a person), with no switch. The rules are
  `src/lib/crm/invoice-evidence-chain.ts`; the reads `src/app-layer/usecases/crm/invoice-evidence-chain.ts`
  (`GET …/crm/finance/evidence-chain`). The population is every intent HANDED_OFF, ISSUING, LINKED or IN_REVIEW
  (QUEUED and HELD are outside: the chain starts when finance takes an entry). The gaps, with the owner's thresholds:
  `HANDED_OFF_NO_LINK` (14 days from the HANDED_OFF event with no effective link), `LINKED_NO_RECORD` (7 days from the
  effective link's `recordedAt` with no live balance observation and no live status fact), `ATTEMPT_UNRESOLVED` (an
  attempt whose effective state is UNKNOWN, at once) and `IN_REVIEW_OPEN` (a link in review, its age shown). An empty
  population (counted by the database) is NOT_ASSESSED; any read past its cap makes the verdict INCOMPLETE, naming
  the read and listing no entry. Each read is bounded by the work outstanding, never by history: handed-off entries
  with no link, open attempts and references in review workspace-wide, and only those linked references that carry
  no record or carry a correction or retraction (exact, because the shape CHECKs make every other record live).
  Nine reads whatever the population. It writes nothing and changes no intent. Measured like F1′: an oracle
  worked out from each entry's own detail, zero mismatches (`tests/integration/crm-invoice-evidence-chain.test.ts`).
  The first build left revision reconciliation out, as a read that grows with history.
- **Second gate (built 18 December 2026, owner's choice the same day).** Revision reconciliation, bounded: a new gap
  `REVISION_NOT_RECONCILED` for an entry still in flight (HANDED_OFF, ISSUING or IN_REVIEW) whose reconciliation
  reads NEEDS_REVIEW, judged by the finance queue's own `reconcileWith` over its revision (lines included) and stored
  PDFs. At most `EVIDENCE_RECONCILE_MAX` (200) in-flight entries are re-priced, read one past the cap; past it the
  verdict was INCOMPLETE naming the read (PARTIAL since the hardening below). Their revisions and documents are read in batched statements, as a handoff's
  planning does, so the statement count does not grow with the entries (twelve reads; twenty-two statements per call
  in the integration test, the same at two population sizes). LINKED entries are never re-priced: their invoice is
  issued, so the set stays the work outstanding, and each entry's own sheet still shows its reconciliation. The gap is a
  reading of the present, not a clock. The oracle now includes it, with a handed-off entry and a linked
  one each given an altered stored PDF: the first is a gap, the second is not.
- **Hardened (24 December 2026, owner decision the same day).** Past 200 entries under way the verdict is PARTIAL, not
  INCOMPLETE: every other gap is listed, with the mismatches found among the oldest 200, and the sheet says the rest
  were not compared. Any other cut read still lists no entry, and a cut is now logged. A new gap, `ISSUING_NO_INVOICE`:
  an entry whose latest issue attempt made no invoice (refused, never sent, or reconciled as not issued) and that
  nobody has tried again for 14 days. One more read, thirteen in all. The sheet shows when its answer was read, says
  when a refresh failed, and reads again after any change to an entry
  (`docs/implementation-notes/2026-12-24-invoice-evidence-chain-hardening.md`).
- **Next.** P13 (the CRM-only release on external books), and the ERP side of the status message once ERP has a
  ledger.

#### F6 · Per-module release — partly unblocked

- **Built.** `OrganizationModuleGrant`, `TenantModuleOptOut`, `ModuleOutboxEvent` and `TenantModuleRole`
  (`prisma/schema/modules.prisma`), the organization's module policy mode, the module gate and registry, the
  `MODULE_POLICY_REVISION` constant, and F2's own switch (`TenantSecuritySettings.evidenceGapPanelEnabled`). Since the
  re-plan, Business P12 (19 to 23 December 2026) added the release controls: `OrganizationModuleSubscription`,
  `ModuleBillingEvent` and `OrganizationModuleSeat`, a lapsed module that becomes read-only, seats by name, a daily
  lifecycle pass, trials, the owner's export after a term ends, and the organization's "Modules and plans" page.
- **Two slices have everything they read:** the GRC / F2 evidence-gap panel, and F5's evidence chain, which is live and
  reads only CRM tables that exist.
- **Can run now.** F6.H's rehearsal, on CRM: stop the module under load with a cached result and a delayed job in
  flight, then open it again. It needs nothing from P13. It has not been run.
- **Missing.** The CRM-only release itself, which waits for P13. F3 and F4 have nothing to release, and there is no
  generic feature-flag table.
- **Re-plan trigger.** For the CRM-only release, P13 lands. The rehearsal has no trigger to wait for.

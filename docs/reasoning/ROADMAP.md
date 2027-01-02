# Inflect · evidence-gap projection roadmap (reviewed)

> **Status: living design** — reviewed adversarially on 13 December 2026 against `b004f9de7f` (the plan was written
> against `49bfc63303`; no cited coverage, evidence or mapping code moved between the two). Supersedes the unreviewed
> "Tensor Logic implementation roadmap". Findings: [REVIEW.md](REVIEW.md), section "Inflect".
> Gate results: [Review.csv](Review.csv). Brought up to date on 25 December 2026, with the owner's decisions of
> 31 December, and on 1 and 2 January 2027 for F3 and F4.

## Current state (true today)

### Is the plan complete? No (25 December 2026)

| Phase | Where it stands |
|---|---|
| F0, fixtures | Built. A person still has to read the expected results. |
| F1, the projection | Built, found wrong on 24 December, repaired. It agrees with both real sweeps. |
| F2, the evidence-gap panel | Built, found wrong, repaired. Off by default. Nobody has measured whether it saves review time. The study is prepared, and nobody has done it. |
| F3, audit | Planned again in three small steps, and the first is built: a page says when the request its data came from was reopened after the import. The product counts stock against the book itself now, so half of the offline code is removed. The other half runs on made-up fixtures, and nothing in the product reaches it. |
| F4, ERP and Bulgarian filings | The first slice is run: ERP named all six planned mistakes, and six gaps were found beside them. All six are repaired. Tax that may not be deducted now has a way to the cost, and December waits for it. No accountant or payroll person has read the fixtures. |
| F5, the invoice evidence chain | Built, found wrong, repaired. One of seven cases failed as written. The owner decided it on 31 December, and it is repaired. A finance person still has to try it. |
| F6, release per module | Rehearsed on CRM. Not released to a chosen pilot workspace. |
| C4, say when a read was cut | Built. Three of its five gates had been passed wrongly; all three are repaired. |

- **What a user could have been told wrongly.** One rule of this plan is that missing evidence reads as unknown. It was
  broken at least three times on main: a comparison from ISO 27001 said nothing was reached (F1-1); the panel could say
  "No evidence gap" when a review date was about to take the last evidence away (F2-1); and the evidence chain could
  say "No gaps" over an invoice that was refused and never tried again (F3-2). All three are repaired.
- **What nobody knows.** How often a real workspace has an evidence gap or an invoice gap. The production counts of
  31 December found two workspaces with evidence and none with CRM. Every other figure on this page comes from fixtures. No compliance or finance person has used either feature, as far as is recorded.
- **What merged last.** Two completion packages: FC1 (#6794) and FC2 (#6801).
  [Review.csv](Review.csv) names the merge commit of each row.
- The last table on this page says what is done, what can be done now and what waits for whom.

### What the code does

- **Requirement coverage is link existence.** `DIRECT` when a non-deleted control links the requirement; inherited
  routes give `PARTIALLY_COVERED` (an INTERSECT-or-stronger mapping, capped below COVERED) or `REVIEW_NEEDED`
  (RELATED only); otherwise `NOT_COVERED` (`classifyRequirement` in
  `src/app-layer/usecases/framework/inherited-coverage.ts`). `coveragePercent` is mapped requirements over total
  (`computeCoverage` in `src/app-layer/usecases/framework/coverage.ts`). Evidence plays no part in either.
- **"Approved and current" evidence** is APPROVED, not archived, not deleted, `expiredAt` null or later than `now`
  (`isCoverageQualifyingEvidence` in `src/lib/compliance/coverage-evidence.ts`). `expiredAt` is written by the
  retention sweep (`runEvidenceRetentionSweep` in `src/app-layer/jobs/retention.ts`); the future dates `retentionUntil`
  and `nextReviewDate` are not read by this predicate. `evidenceFreshnessBucket`
  (`src/lib/evidence-review-currency.ts`) is a second definition.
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
- **Both of NIS2's representations count in what a mapping reaches** (1 January 2027). They share no requirement
  code, so until then inherited coverage reached nothing through NIS2's mappings. The pairing table of the mapping
  reports now serves inherited coverage, the Frameworks list's hint, coverage on two dates and the evidence-gap panel
  too, by one rule (`src/app-layer/services/paired-requirement-reach.ts`), for all fifteen paired articles. An article
  that is part of a library row composes its strength, so it says less. A control on a library row is not an article's
  own control: the coverage percentage, readiness and the Statement of Applicability do not move. The owner said yes
  after reading the production figures ("What the owner decided", below). The check that counted them has been removed.
- **History, from its start date on** (31 December 2026). Links between evidence, controls and requirements are still
  hard-deleted, and the importer still overwrites a mapping's strength in place. The database now records each change
  beside them, by trigger: `CoverageHistoryEvent` for a workspace and `RequirementMappingRevision` for the mappings, as
  ids, states and dates. A state before `CoverageHistoryCapture.startedAt` cannot be reconstructed. Mapping-set versions
  are still labels, not snapshots, and the record does not hold what a framework's requirements were.
- **Overlapping features.** Evidence expiry monitor (30/7/1-day windows, accepts `now`), retention notifications,
  the readiness report's `missingEvidence`, control health's freshness gate.
- **Not built.** A released snapshot manifest, and the snapshot contract between modules (a client's file has a receiver since
  Audit Phase 6, `AuditDataset`). No generic feature-flag table. Built since this list was first written: corporate tax and SAF-T files, prepared, checked and
  recorded but not sent by the product (P19, #6788), the CRM pilot (P13, #6758), ERP books, VAT and the
  monthly close (P14–P18), bank statements and their matching (P20, #6777), employment records (P22), payroll with the
  figures declarations 1 and 6 are made from (P23, #6789; the product does not file them, and since P24, #6813, stores and follows them), and ERP's answer to CRM about
  an issued invoice (#6779). An audit engagement exists too: it is `AuditCycle` (`prisma/schema/audit-workflow.prisma`).
  See F3 to F5 below.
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
  listed as reached through a mapping; one whose own control loses evidence is, with how many others keep theirs or only
  until a review. `impact` is FULL when no other linked control keeps its evidence and none rests on evidence due for
  review by the horizon, and never for a mapped requirement. A requirement can be reached by a control linked to it and
  by another through a mapping: each mapped control then says so beside its name. FULL comes before PARTIAL, linked
  before mapped, the soonest lapse first, then the code. The mapping named is the strongest that reaches the
  requirement, then the lowest id. Requirements of packs the workspace did not choose are left out, as the coverage
  figure leaves them out.
- **No source revision is carried, and here is why.** The original plan asked for one on each result, to be checked
  before use. Nothing here is stored: each request works the answer out from the rows as they stand, asks permission
  afresh, and carries the instant it was worked out (`now`), which the panel shows. The links open the control and the
  evidence themselves, which authorize again. A page left open can still show an older answer until its next refresh,
  under its date. A marker would be needed the day an answer is stored or acted on by a job.
- **Each answer is counted and timed**: `evidence_gap.report.count` and `evidence_gap.report.duration`, by outcome
  alone (`src/lib/observability/metrics.ts`). No tenant or framework is a label.

## Review and hardening (24 December 2026)

Everything this roadmap shipped was reviewed on 24 December 2026, each finding checked by a second reviewer against
the code. The findings were fixed in three packages: F1 the framework comparison (#6769), F2 the evidence-gap panel
(#6776), F3 the invoice evidence chain (#6781).

**How it was reviewed, and how it was not.** The plan asks for an independent review of each phase before it passes.
That did not happen: F0 to F5 and C4 were marked PASS, or built, by the agent that wrote them, and no pull request has a
review on GitHub. The one adversarial review came afterwards, by agents, over the whole programme in three repositories:
138 findings raised, 127 confirmed. Each package since then has had an independent agent review before its merge, and
what it raised was repaired first: two issues in F1, one in F2, one in F3, three in FC1, one in FC2. A final agent
review of what is on main and in FC2, on 25 December, raised 13 more, repaired in FC2; the two that changed what a user
sees are F2-11 and F2-12 below. Another agent reviewed those repairs before the merge and raised 4, repaired in FC2 too;
no review after that one was recorded when this was written. **No person has reviewed any of it.** The agents' records
are not kept in this repository. On 25 December every row of the register was decided again: PASS now needs both the
checks on a merged commit and a recorded review.

One row below is one defect; findings that described the same defect are merged. "Fixed"
means the code changed and a test that failed before the change passes; for the two documentation rows, F2-9 and F3-5,
that the text was corrected. The gate rows are in
[Review.csv](Review.csv), and the reasons are in the package's note:
`docs/implementation-notes/2026-12-24-framework-comparison-hardening.md`,
`docs/implementation-notes/2026-12-24-evidence-gap-panel-hardening.md` and
`docs/implementation-notes/2026-12-24-invoice-evidence-chain-hardening.md`.

| # | What was wrong | Status | Package |
|---|---|---|---|
| F1-1 | "Compare with another framework" reported nothing reached from ISO 27001, SOC 2 and twelve more, because it walked only from the row a user can open and the mappings hang off the library row. | Fixed | F1 |
| F1-2 | NIS2's two rows share no code, so its Traceability sheet and any comparison with it said no mapping existed. | Fixed for the two reports (F1). Inherited coverage follows since 1 January 2027, by owner decision | F1 |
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
| F2-10 | The first wording of the re-review list offered a new review as a remedy, which moves no date (found while fixing F2-1). | Fixed. The owner decided on 31 December that an approval does not move the review date | F2 |
| F2-11 | A control that reached a requirement only through a mapping stood under the badge "Linked directly" when another control was linked to it. In the same way, one mapping spoke for a control that another mapping brought. | Fixed: each control's own route is in the answer, and a mapped control says so when the badge names another way | FC2 |
| F2-12 | A workspace on NIS2 alone was told that what its other frameworks reach is not shown, though it held nothing there. | Fixed. The notice is gone since 1 January 2027: those mappings are followed | FC2 |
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
  of the engineering side; the owner accepted it on 31 December 2026 ("What was replaced", below).
- *`reach` against a plain semi-join:* the SQL statement gives the same classes and the same requirements. On cost it
  is ahead: one read a tenant against about four, and 428 rows against 1,829 over the 60 tenants. (An earlier count
  took in every framework in the test database, which varies with what other suites leave there. The projection does read the whole framework
  catalogue when a control is affected; only the four frameworks each set creates are counted here.) `reach` is kept
  because that statement carries no witness, no cause, no choice of the strongest mapping and no named cut, which is
  what the panel shows, and because the code spellings of a framework's two representations are reconciled in
  TypeScript, by the same functions coverage uses. The panel is one admin-only read. If the evidence-gap metrics show
  it slow, or INCOMPLETE on a real tenant, the semi-join is the first thing to try.
- *Prevalence on production is not known.* The `VM check` workflow has a counts-only check for it,
  `evidence-gap-prevalence`. It ran on 31 December ("What the counts found", below): two workspaces, too few to say.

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
- **Name the bound** (done 18 December 2026, #6495). The Frameworks list's hint carries `truncatedBy` beside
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

- **Coverage on two dates** (built 31 December 2026; owner decision of the same day: build history and keep it for the
  life of the workspace). `?action=history&from=&to=` on the framework route compares two days on or after the day the
  record began: the figures of each, and for each requirement the controls, evidence and mappings that changed. It asks
  the product's own rules at each date and has none of its own. A day before the record is refused with a reason, a day
  on which nothing reached the framework reads "Not assessed", and a read at its limit gives no comparison. Evidence is
  left out for a reader without `evidence.view`, and controls are not named to one without `controls.view`. A replay of
  seeded random writes holds the record to the live tables and the live figures at every moment
  (`tests/integration/coverage-over-time.test.ts`; `docs/implementation-notes/2026-12-31-coverage-history.md`).
  The owner kept three things on 1 January 2027: the panel is off by default (Admin → Security), everyone who can see the
  framework can see it, and a day ends at midnight UTC.

### Parked behind owner decisions

- **F2 · reviewer-time study.** The panel is built (Done, above); whether it saves review work is not measured.
  That needs real reviewers on real tenants, counted in tasks and classifications, not minutes alone. The material for
  a first step is prepared (25 December 2026): 20 made-up cases, a moderator script, a blank scoring sheet and the
  expected answers, in [f2-study](f2-study/README.md). An agent wrote the cases and checked the answers by running the
  panel's own function over them. **Nobody has done the study.** It needs three reviewers, and a target the owner writes down first, because the
  gate's "target" was never given a number. **The study alone does not pass the gate.** Its cases are made up and it
  does not test the page, so review time on real workspaces still has to be measured after it. Made-up cases cannot say
  how often a real workspace has a gap either.

### What the owner decided (31 December 2026)

"Decided" is not "built". The last column says which.

| Question | The owner's answer | Built? |
|---|---|---|
| May sellers see what a customer paid (F5.H)? | They see whether an invoice is paid, partly paid or unpaid. They never see an amount. Finance sees the amounts too | Yes, in the change that added this table |
| ERP also issues an invoice for an entry: may it still be issued through the accounting connection? | No. Issuing there is blocked until finance settles it or ERP voids its invoice, and the screen names the ERP invoice | Yes, on 31 December, in the change after that one |
| May the two counts of real gaps run in production? | Yes, both. The owner approves each run | Both ran on 31 December ("What the counts found", below) |
| Should approving evidence again move its review date (F2-10)? | No. The date stays set by hand | Nothing to build: it works that way |
| Should coverage follow NIS2's mappings? | Yes, both copies of NIS2 count. The owner saw the production figures on 1 January 2027 and said yes, for all fifteen paired articles. Only what is reached through a mapping moves, never the main percentage | Yes, on 1 January 2027 (figures below the table) |
| Is history worth a schema change? | Yes. It is kept for the life of the workspace | Yes. The comparison of two days is built too. It is off by default, everyone who sees the framework sees it, and a day ends at midnight UTC: the owner kept all three (1 January 2027) |
| Which workspaces get the pilot? | None yet. After the counts the owner chose to wait for customers | Nothing to build |
| An Editor and a Reader can open ERP's books, and see there what customers owe. Should that change? | No. The user guide says how to give a seller a custom role without ERP | Nothing to build |
| Six repairs were found by F4's first slice. Are they built? | Yes, all six | Yes, in the change that carries this line (1 January 2027) |
| A bill is moved to a later month by a second person, and part of its tax is claimed nowhere. Should its own month wait? | No. Warn, and do not hold the month. Repair the false objection found beside it | Yes, both (1 January 2027; F4's row 7) |
| The law says where tax that may not be deducted goes (read on 2 January 2027, not confirmed by an accountant). Is it built, and may a month wait for it? | Record it and build it. January to November warn, and only December waits | Yes (2 January 2027; "What the law says", under F4) |
| Are counted tests and seeded random tests accepted where they replaced human or live ones? | Yes, as final. Reviews by people stay open | Nothing to build |

**NIS2's mappings, in production** (`VM check`, run 53061321609, 1 January 2027, six live workspaces, counts only).
In one workspace of the six, requirements change status: fourteen more, of other frameworks, are reached, ten as
partly covered and four as review needed. One more workspace sees extra controls listed beside requirements and nothing
else. The other four see no change. Requirements reached go from 9 to 23, partly covered from 9 to 19. Requirements
with a control of their own are 133 before and after. No status changes on NIS2's own page in any workspace. Counting
only the ten articles that are all of a library row gives the same figures as counting all fifteen. No read met its
limit.

### What the counts found (31 December 2026)

Both are `VM check` runs on production. They read counts only and change nothing.

| Check | Run | What it found |
|---|---|---|
| `evidence-gap-prevalence` | 53005860443 | 2 workspaces have evidence, on 7 controls. No control would lose its evidence within 30 days, and none is due for review. No workspace has the panel on |
| `evidence-chain-prevalence` | 53007844288 | NOT ASSESSED for every gap: no workspace holds CRM. For the panel's own reads, 6 workspaces were looked at and none was cut |

Two workspaces are too few to say how common a gap is. Run both again once a real workspace uses CRM or holds more
evidence.

### What was replaced, and who agreed

The plan of 13 December is not the plan as first written, and it changed again while it was built. **The owner has been
asked about every replacement. The last four were accepted on 1 January 2027.** One row was no replacement but a mistake,
and nobody agreed to it: the PASS the builder gave. It was decided again.

| What the plan asked for | What replaced it | Why | Did the owner agree? |
|---|---|---|---|
| A time and memory gate: 20 per cent faster, five warmups, 30 runs | Counted work: reads and statements. Times are recorded, never a gate | Timing a graph of tens of rows measures noise | Yes, 31 December 2026 |
| 180 review questions written by hand, 60 for development and 120 held out | Seeded random workspaces checked against the real sweeps, with a held-out range | The sweeps are the rule; a hand answer tests one reading of it | Yes, 31 December 2026 |
| Comparing any two dates, over frozen mapping revisions | Today against a later date | Links are deleted and strengths overwritten, so a past state cannot be rebuilt | Yes, 1 January 2027. Asked about history on 31 December 2026, and built: any two days from the day the record began |
| A frozen dataset with one held-out run to pick a method | Fixed rules | Nothing is tuned, so there is nothing to pick | Yes, 1 January 2027 |
| PASS only with an independent review | PASS given by the builder | None: it was wrong. Decided again on 25 December | Nobody agreed to it |
| A source revision on every result, checked before use | The time each answer was worked out | Nothing is stored; each request reads and authorizes again | Yes, 1 January 2027 |
| Sellers see a permitted status in the evidence chain | Finance reviewers only | Stricter than the plan | Yes, 18 December 2026 |
| A switch to hide the evidence chain | CRM's own flag, grant and opt-out | It belongs to the CRM module | Yes, 18 December 2026 |
| New reports start switched off | The two mapping reports went live for everyone who can read frameworks | The owner chose to expose both | Yes, 18 December 2026. The wrong comparison could therefore not be turned off without a release |
| A user test before release | The panel is off by default, with its study parked; the evidence chain is on wherever CRM is | None recorded | Yes, 1 January 2027. The F2 study still waits for three reviewers |

**A rule from this, for the next report:** it starts switched off, unless the owner says otherwise and the row says so.

### F3–F6 re-plan (18 December 2026)

Re-planned per phase against `origin/main` on 18 December 2026. The single "blocked" line this replaces held all four
behind Business P03–P26 and the audit snapshot receiver. Then that was true of F3 and F4 and no longer of F5 or F6. Since
31 December it is true of none.

#### F3 · Audit: the product has its own count now, and half of the offline code is gone

- **What changed.** The audit module imports a client's file into an `AuditDataset`: complete or not usable at all, dated,
  hashed, its lines never edited (Audit roadmap Phase 6). It counts stock against the book, values it, and tells its age
  (Phase 7, `src/lib/audit-inventory/`). The offline code of 25 December was written while neither existed.
- **Compared on 31 December 2026.** The same made-up lines went through the offline difference and through the product's
  `judgeLine`: eight by hand and 20,000 at random. The script was not kept.

  | | Offline | The product | Agree? |
  |---|---|---|---|
  | Units that differ | book less count | count less book, in millionths | Yes, every counted line, with the sign turned |
  | Nobody counted | `UNKNOWN`, out of the total | `TO_COUNT`, no difference, no projection | Yes, every such line |
  | Counted, none there | the whole line is missing | the same | Yes |
  | Worth, when the line is units times cost | units times unit cost | the line's own value, shared by its units | Yes, to the cent |
  | Worth, when it is not | the same, and the rest shown apart | the units' share of the line's own value | No, by exactly that share of the rest |
  | A line with a book of no units | units at the unit cost | no amount | No, by design |

  The two rows that differ are two definitions, and neither is a bug. The product values goods at what they are carried at.
- **Removed.** `difference.ts` and its tests. The worked example of F3.H, six at EUR 60 against five counted, is held in
  `tests/unit/audit-inventory/results.test.ts` now. One refusal was not carried over: `EVIDENCE_NOT_IN_SET`, a count or a
  working paper that names evidence outside the set. The product ties evidence to its record, so an unknown document
  cannot be named, but nothing refuses one that belongs to the audit and not to the data the count stands on.
- **Kept.** `src/lib/audit-snapshot-offline/validate.ts`, on made-up fixtures only. It says whether a review may stand on an
  evidence set, and names every reason it may not. Nothing in the product reaches it, which
  `tests/guards/audit-snapshot-offline-is-unreachable.test.ts` holds. Two of its questions have no answer in the product,
  from reading the code: which of two different stock lists for one day counts; and whether the rows add up to the total
  the client states. A third, whether the file's request was reopened after the import, is answered since order 1 below.
- **The plan from here**

  | Order | What | Entry condition | Kill condition |
  |---|---|---|---|
  | 1 | **Built on 1 January 2027.** Say it on the page when a dataset's request was reopened after the import, and on every count and run that stands on it. Reads only. Size S | Met: the test failed on the code before the change, with nothing said on any page | Not met on synthetic audits: a request nobody reopened, one reopened before the import, and one accepted again with the same file say nothing. Still open: the first firm says it never reopens an accepted request |
  | 2 | One list per day is the one the audit stands on, chosen by a person. The others stay readable. Size S to M, one column | A real audit has two different lists for one day, or the finance reviewer asks for it | Two audits pass with one list each: then a sentence on the page is enough |
  | 3 | The client's own totals, typed or in the file, asked at the import beside what was read. Size S | Step 7f of the audit roadmap is built, so that a difference can become a request | The balance in the accounts already catches every case tried |
  | 4 | Delete `validate.ts`, its tests and its guard | 1 to 3 are built or killed | None: this is the end of F3 |

  What order 1 says. While the request is not accepted: when it was last sent back or cancelled. Once it is accepted again:
  only that the client added something since the import, because the product cannot tell a replacement from an addition.
  It never says that the data is wrong, and it stops nothing. What the rows cannot show is in
  `docs/implementation-notes/2027-01-01-dataset-request-reopened.md`.

  A signed manifest with revisions, as `validate.ts` imagines it, is not planned: no client sends one.
- **What waits for people.** A finance reviewer reads (a) the rule that goods are valued at what they are carried at;
  (b) whether a line with a book of no units should show an amount; (c) the worked examples of Phase 7, before a firm relies
  on them; and (d) two findings that can overlap. Two desks at EUR 150 are carried at EUR 305 and one is there: the count
  says 152.50 and the valuation 5.00, and the books are too high by 155.00, not 157.50. No page found adds them up. An audit
  firm has to use the product before order 1 to 3 can be judged on real work, order 1 included.

#### F4 · ERP and Bulgarian filings: the first slice is run, and the six repairs it called for are built

- **The question.** Does a check across the ledger, the VAT returns, payroll and SAF-T find a mismatch that ERP's own checks
  miss? **The answer: yes, five times, and a sixth time they objected to work that is right.** None needs a report of its
  own. Each was repaired inside a check the product has.
- **What was run.** Planned mistakes, one at a time, through the product's own usecases on a real database, and then
  ordinary months in which nothing is wrong: `tests/integration/erp-cross-document-mistakes.test.ts` (VAT, VIES, SAF-T,
  receipts, the mandate) and `tests/integration/erp-cross-document-payroll.test.ts` (payroll and declaration 1). The two
  switches that keep a SAF-T file in ERP are opened inside the test only. In the product, sending is off and the validator
  reads unresolved, so what is said below about an accepted SAF-T file cannot be seen yet.
- **ERP named all six mistakes of F4.H before any repair.**

  | Mistake | What names it |
  |---|---|
  | One cent between the ledger and the VAT return, an open item, SAF-T or payroll | `LEDGER_ONLY` before the return is approved; the close's VAT, receivables and payroll lines; `SALES_NET_DIFFERS`, and no file is written |
  | Payroll not complete | `PAYROLL_MISSING`, `PAY_RUN_NOT_APPROVED`, `PAY_RUN_NOT_POSTED` in the close |
  | A late credit note | Held with `PERIOD_FILED`; `VAT_UNDECIDED` in both closes; the next return is stopped |
  | An expired mandate | `ERP_NAP_AUTHORITY_EXPIRED`, for VAT and for SAF-T |
  | A receipt number used twice | `ERP_TAX_INCOMING_NUMBER_USED`, across both services |
  | Acknowledged, then rejected | The filing calendar owes it again; for VAT the close says `VAT_RETURN_REJECTED` too |

- **What nobody was told, and what the product says now.** The owner approved the repairs on 31 December 2026. They were
  built the same day and corrected after an independent review.

  | | What went wrong | What is said now, and where |
  |---|---|---|
  | 1 | February's bill, late and claimed straight in March, stopped February's close although nothing was wrong | Nothing. The close takes the part March claims as explained, while the books hold exactly the bill's tax or exactly the claim. What is not claimed, and a cent beside it, still differ |
  | 2 | A VIES statement nobody prepared, or a filed one left short by a later EU supply | "Not prepared" or "changed since it was filed": the filing calendar, and a warning in the close. Only for a book registered for VAT |
  | 3 | A document decided into a month already filed and closed, whose new return nobody prepares | "Changed since it was filed": the filing calendar |
  | 4 | An accepted monthly SAF-T file, and then the month's books changed | "Changed since it was filed": the calendar and the file's page. Reopening the month names the file |
  | 5 | An approved pay run that left somebody out, and a close that agreed without a word | The run's number, as a warning in the close. Not who, and not how many |
  | 6 | A hire whose start has passed and whose register record is not registered | A warning in the time month and when it is approved. A restricted hire is named to payroll only |
  | 7 | A bill a second person moved to a later month, part of whose tax no month claims. Added on 1 January 2027 by the owner's decision | How much of such bills' tax is claimed nowhere, and their numbers: a warning in the close of the month they stand in. Before the year's share of partial credit is recorded it says that the amount is not known. Since 2 January 2027 it names every such bill of the month, and a person can put the tax in the cost |

- **What the law says about tax that may not be deducted, and what is built on it (2 January 2027).** It is part of the
  price of what was bought (СС 16 т. 4, СС 2 т. 5.1; ЗСч чл. 24 ал. 2). It is put there by a correcting entry (ЗСч чл. 11
  ал. 1 т. 4), in the bill's own month while that is open and in the first open month otherwise. A bill's page now has
  "Add VAT to the cost", which works the amount out and posts it for the person who asks. January to November warn of a bill
  whose tax is claimed nowhere, and **December waits until every bill of the year is put right**, as the owner decided. Read
  in the law on kik-info.com; **no accountant has confirmed it.** Design, sources and limits:
  `docs/implementation-notes/2027-01-02-bill-vat-to-cost.md`.
- **Repairs 2 to 7 only warn.** They hold no month, and there is no new page, no migration and no new setting. What holds
  December is the bullet above. None says
  that a correction is owed. A SAF-T file is compared by the journals posted since, never by its source hash: one new name in the master records
  would mark every file made before.
- **Ordinary months raise nothing.** A year in one book, with 12 VAT returns, 3 VIES statements and 12 monthly SAF-T files,
  and three months of payroll, are prepared, filed and closed with no objection and no warning. Not in them: stock, foreign
  currency, a partial tax credit, imports, assets, the yearly SAF-T file and the annual statements.
- **Two bugs were repaired on the way.** A bill taken back out of a filed month, entered again and then moved by a second
  person was objected to for its whole tax although the books were right; a moved bill now meets the one taken back, as far
  as its own tax goes. And a month's VAT return and VIES statement were read in the order their rows happened to
  have, and a SAF-T file keeps a hash of their ids in that order. The service and the id decide the order now
  (`frozenPackagesInTx`).
- **Known limits.**
  - A late bill claimed straight in a later month, of which only a part may be deducted, still gets an objection for the rest
    until that rest is put in the cost. Then the month agrees. Taking the bill back and entering it again under another
    number also closed the month, and does not fit the law: the books then hold a number no document has (ЗСч чл. 6 ал. 1
    т. 1).
  - **A bill a second person moved is accepted whole, and the tax that no month claims is said as a warning (row 7).** The
    owner decided on 1 January 2027: warn, do not hold the month. It stays on the account until a person puts it in the
    cost, and December waits for that. The amount is counted bill by bill, so it may differ from the return by up to half a
    cent for each bill with a partial credit.
  - **Not covered by the way to the cost.** The yearly correction of partial credit is a line of December's return, and ERP
    writes no entry for it. Goods in stock or sold, and an asset already registered, do not pick the amount up: the person
    chooses the account. A bill left out of every return is not named. December looks at its own year only.
  - **A late bill taken back while the later month still claims its tax is not told apart.** February's close says nothing,
    and it is right: nothing stands in February. March's return lists the 16.00 as a correction of an earlier month, for a
    person to sign, as it lists every late claim. It does not say that the bill is gone. March's close agrees with what was
    signed. Tried on 1 January 2027 and recorded by a test. Not to be built now.
  - A VIES statement approved and not filed yet, and then made short, is not marked. A return recorded as filed with no file
    in the product cannot be compared. The yearly asset file and the files made on request are not covered.
- **What waits for people.** The fixtures were built and run by an agent. No person has read them, so none counts as approved.
  - *An accountant or a tax lead:* (1) is the reading above right: the tax goes to the cost, on the
    bill's own day or the first open month's, and only the year's end waits; where does the yearly correction of partial
    credit go in the books (ЗДДС чл. 73 ал. 8), and what happens with goods already sold; (2) does "changed since it was filed" ever mean that a
    correction is owed, for VAT, VIES or SAF-T, and by when; (3) should a missing VIES statement hold the month?
  - *A payroll reviewer*, on the payroll fixtures as a separate set: (4) may the close say that a run left somebody out, in a
    small group too; (5) should a hire not registered yet hold the time month?
  - *A controller* reads the VAT, VIES and SAF-T fixtures.
- **What already checks this, and must not be built again.**

  | Area | What it compares today | Where |
  |---|---|---|
  | Monthly close | Undecided work; open items against control accounts; the VAT movement against the approved return, and whether that return is out of date; whether a VIES statement is missing or changed; payroll journals against approved runs, and a run that left somebody out; bank balances | `readUnpostedInTx`, `readSubledgerInTx`, `readVatInTx`, `readPayrollSourceInTx` in `src/app-layer/usecases/erp/close/sources/` |
  | VAT and VIES | Every difference between the registers and the ledger, each signed off; late documents held for a second person | `buildBridge` and `buildVies` in `src/lib/erp/vat/`; `src/app-layer/usecases/erp/tax-entries.ts` |
  | Payroll | A run against its payslips, its journal and the figures of declarations 1 and 6; what was accepted in those declarations against payroll now | `reconcilePayRun` in `src/lib/erp/payroll/reconcile.ts`; `src/app-layer/usecases/erp/hr/payroll/approval-check.ts`; `readDeclarationMonth` in `src/app-layer/usecases/erp/hr/declarations/views.ts` |
  | SAF-T | The file against the ledger, the open items, sales and purchases, and the VAT return's boxes | `tieMonthInTx` and `tieYearInTx` in `src/app-layer/usecases/erp/saft/tie-outs.ts`; the separate validator in `src/lib/erp/saft/validator/` |
  | Filings | One number per receipt; a receipt is not an acceptance; an expired mandate stops a filing; whether a month changed after it was filed | `src/app-layer/usecases/erp/tax-standing.ts`; `src/app-layer/usecases/erp/filing/standing.ts`; `src/app-layer/usecases/erp/filing/attempt-outcomes.ts`; `src/lib/erp/nap-authority.ts` |

**What F4 must never do.** By itself it never writes to the ledger (the entry above is a person's act on a bill's page), a tax entry, a package, a packet, an attempt or a statement. It
never files, hands off or records a filing, and never changes a filing's status. It never says that a correction is owed or
gives tax advice. Its strongest sentence is "changed since it was filed". Amounts are compared exactly, in minor
units, with no tolerance. An unknown input stays unresolved. The SAF-T validator gate stays as it is, and F4 never marks a
tax, payroll or SAF-T rule table as reviewed.

#### F5 · CRM handoff — mostly unblocked

- **Built.** Business P06–P07 in `prisma/schema/crm.prisma`: `CrmInvoiceIntent` (with `CrmInvoiceIntentEvent`),
  `CrmInvoiceHandoffBatch` / `CrmInvoiceHandoffRow`, `CrmInvoiceLink`, `CrmInvoiceAttempt`,
  `CrmInvoiceBalanceObservation`, `CrmInvoiceStatusFact` and `CrmAccountingConnection`, with the usecases under
  `src/app-layer/usecases/crm/invoice-*.ts`.
- **Landed since the re-plan.** P13, the CRM pilot on external books (#6758). The ERP side of the status message
  (#6779): ERP answers CRM about an invoice it issued, the entry's issuer reads `ERP`, and its invoice is linked like any
  other. An ERP invoice with other figures holds an entry still queued (`ERP_FIGURES_DIFFER`), which the finance queue
  shows. On an entry already handed off or linked, an ERP invoice waits in review whatever its figures, and the chain
  lists it as `IN_REVIEW_OPEN`.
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
- **Accepted quotes finance never received (25 December 2026, owner decision the same day).** A new gap,
  `ACCEPTED_NOT_OFFERED`: every accepted, current revision at a team account, on a deal not lost, with no finance entry
  14 days after its acceptance was RECORDED, whatever stopped it. Waiting for a sales order to be opened or confirmed
  does not hide it: the queue's own exclusion code only chooses the next step shown. Left out, and said so on the sheet:
  quotes on lost deals, quotes whose only sales order was cancelled, quotes at private accounts, and entries still
  queued or held. At most 200 are read, oldest first; past that the verdict is PARTIAL and names the cut.
- **An invoice ERP also issued (31 December 2026, owner decision the same day).** When ERP issues an invoice for an entry
  that cannot take it (it is being issued through the connection, is in review, or is held or queued with other
  figures), CRM keeps it beside the entry (`CrmInvoiceErpNotice`) and names it. Until finance settles it, or ERP voids
  it, the entry is not issued, not released from hold and takes no typed number; reconciling an unknown attempt stays
  possible. A new gap, `ERP_ALSO_ISSUED`, lists it at once, for a held entry too. ERP answers that came before this
  change are in the audit trail only and are not listed
  (`docs/implementation-notes/2026-12-31-erp-also-issued-blocks-a-second-invoice.md`).
- **What each row says (the same day as the accepted quotes).** The customer, who issues the invoice, the last thing confirmed about it, and one
  next step for every kind of gap. Overdue follow-up tasks are not on the sheet: the CRM sales report counts them
  (`overdue_tasks`, Business P11).
- **Each answer is counted and timed**: `crm.evidence_chain.count` and `crm.evidence_chain.duration`, by outcome alone.

**F5.H, case by case (25 December 2026).** Run by an agent on local services; an independent agent reviewed the package
and raised one issue, repaired before the merge. No person has reviewed it. Rollback: revert the
commit; no schema, permission or audit change. A workspace can also switch CRM off, which was rehearsed (F6 below).

| Case | Verdict | Evidence |
|---|---|---|
| An accepted offer replayed during an issuer switch leaves one instruction and one invoice | PASS | `crm-invoice-review.test.ts`, "keeps both alternate paths blocked" and "adds nothing on replay" |
| An unknown outcome stays on hold, is never issued again, and is listed | PASS | the same file, "holds a crash after the book accepted" |
| ERP, then CRM, withdrawn while an attempt is unknown: still unknown, blocked and listed, and so after CRM is back | PASS | the same file, "keeps an unknown request unknown" |
| CRM works with external books and ERP off | PASS | the same file, on a workspace granted CRM alone |
| A suggestion never sends or issues anything | PASS | `crm-invoice-evidence-chain.test.ts`, "moves nothing" |
| A seller sees no ledger, payroll, compliance evidence, audit workpaper or evidence chain | PASS, for a seller whose role holds CRM keys only | `crm-invoice-review.test.ts`, "shows a seller no ledger" |
| A seller sees no payment detail | FAIL as written on 25 December: a seller saw an invoice's unpaid and settled amounts. PASS since 31 December, as the owner decided: the payment state, never an amount | `crm-evidence-chain-side-doors.test.ts`, "what a customer paid"; `crm-invoice-status.test.ts`; `crm-sales-metrics.test.ts` |

Remaining risks. A built-in Editor who sells also holds the ledger and evidence view keys, so in a workspace with ERP and
compliance they see both, and in ERP's own books they can read what customers owe. Only a custom role narrows that.
No real accounting provider can be written to yet, so the unknown and refused outcomes come from the synthetic book. The person test below has not been run.

#### F6 · Per-module release — rehearsed on CRM, the release itself is the owner's

- **Built.** `OrganizationModuleGrant`, `TenantModuleOptOut`, `ModuleOutboxEvent` and `TenantModuleRole`
  (`prisma/schema/modules.prisma`), the organization's module policy mode, the module gate and registry, the
  `MODULE_POLICY_REVISION` constant, and F2's own switch (`TenantSecuritySettings.evidenceGapPanelEnabled`). Since the
  re-plan, Business P12 (19 to 23 December 2026) added the release controls: `OrganizationModuleSubscription`,
  `ModuleBillingEvent` and `OrganizationModuleSeat`, a lapsed module that becomes read-only, seats by name, a daily
  lifecycle pass, trials, the owner's export after a term ends, and the organization's "Modules and plans" page. P13
  added the pilot's readiness checks and dispatch hold.
- **Two slices have everything they read:** the GRC / F2 evidence-gap panel, and F5's evidence chain.
- **The stop-and-reopen rehearsal has been run** (25 December 2026, `tests/integration/crm-stop-reopen-rehearsal.test.ts`;
  local PostgreSQL, a live Redis, a BullMQ queue and worker). CRM was switched off for a workspace while eight readers
  asked for the evidence chain, with an answer already on a screen, a job queued, an event not yet dispatched and an issue
  attempt unresolved.

  | What | Outcome |
  |---|---|
  | Requests begun before the stop | 23 answered, 1 refused (404) |
  | Requests begun after it | all 40 refused (404) |
  | The queued job | not run: paused, `MODULE_NOT_HELD` |
  | The event not yet dispatched | held back for good, never sent later |
  | CRM's records | 86 rows in 22 tables, the same before, while stopped and after reopening |
  | The unresolved attempt | still unresolved, still blocked, listed again after reopening |
  | An older worker | leaves an event written under newer module rules to a worker that knows them |
  | Work done after reopening | applied once |

  Two things an operator should know. Work stopped with the module is not replayed: a deal won just before the stop did
  not make its account a customer, and somebody has to do that by hand. And the server cannot take back an answer already
  on a screen: the next refresh is refused, and the sheet says so above the earlier reading.
- **F2's switch, on, off and on again** (the same file): off reads no evidence at all, on again gives the same answer, each
  turn is in the audit trail, and CRM is served beside it throughout.
- **Shadow runs on synthetic workspaces.** For F5, `tests/integration/crm-evidence-chain-shadow.test.ts` builds a seeded
  workspace and compares the chain with an oracle worked out entry by entry. For F2, it is the 60 random tenants of
  `tests/integration/evidence-gap-random-tenants.test.ts`, above.

  | F5 run | Judged | Gaps | Statements | Time | Mismatches |
  |---|---|---|---|---|---|
  | 40 records, seed 2612 | 24 entries, 8 quotes | 22 | 41, and 41 at half the size | 59 ms | 0 |
  | 240 records, seed 2612 | 136 entries, 50 quotes | 122 | 41, and 41 at half the size | 95 ms | 0 |
  | 240 records, seed 90210 | 143 entries, 42 quotes | 127 | 41, and 41 at half the size | 90 ms | 0 |

  With both limits lowered to one, each run read PARTIAL, still listed every other gap, and had no mismatch.
- **Missing.** Real customers' data has not been measured, and no workspace is recorded as a pilot for
  either slice. F3 has nothing to release. F4's repairs are part of ERP's own
  pages and need no release of their own.
- **Next.** Which workspaces get the CRM pilot is the owner's decision. On 31 December 2026, after the two counts, the
  owner chose to wait for customers.

#### Person tests — prepared, BLOCKED

Nobody has taken these. Each needs a person who does the job, on the owner's say, and no result may be written here
until one has. **Status of both: BLOCKED (no participant).**

- **F5, a finance reviewer, about 20 minutes.** On a synthetic workspace holding one gap of each kind, with the sheet in
  the person's own language, first on a laptop and then on a phone:
  1. "Open the evidence chain. What is it telling you?" They should say that these are records with something missing, not
     errors.
  2. For each of the eight gaps: "What would you do next, and who does it?" Write down the answer before they click.
     Compare it with the sheet's next step.
  3. "Which accepted quotes are not here?" They should find the sentence about lost deals, cancelled orders, private
     accounts and queued entries.
  4. Turn the network off and refresh. "How old is what you see?"
  5. Show the partial notice. "Is this list complete?"
  Record per step: right, wrong or needed help, and their words. It passes when no wrong next step was taken and nobody
  read a partial or old list as complete.
- **F6, a workspace owner and an operator, about 15 minutes.** The operator switches CRM off while the owner has it open,
  waits, and switches it back on.
  1. The owner: "What happened to your records?" and later "Is anything missing?"
  2. The operator: "Which work has to be done again by hand?" They should name what was stopped with the module.
  It passes when both answers are right without help.

#### Rough sizes

An engineer's guess, to compare pieces with each other. S is one pull request, M two or three, L more than three.

| Piece | Size |
|---|---|
| F2, the reviewer study: the material is prepared; what is left is three people's time, and then a measurement on real workspaces | No code |
| F3, what is left of its plan: orders 2 and 3 | S to M, and S |
| F4, what is left: three people read the fixtures and answer five questions | No code |
| F4, an entry for the yearly correction of partial credit. After the accountant's answer (1) | S |
| F5, what is left: the person test | No code |
| F6, turning both slices on for a pilot and counting what they flag | S to prepare, then some weeks of use |

### Where it stands (25 December 2026; F3, F4 and the owner's decisions corrected on 1 and 2 January 2027)

| Done | Can be done now, by anybody on the code | Blocked, and by whom |
|---|---|---|
| The framework comparison, repaired (F1, #6769) | — | — |
| The evidence-gap panel, repaired (F2, #6776), off by default | — | — |
| The invoice evidence chain, repaired (F3, #6781) | — | **Customers:** the owner waits for them before choosing CRM pilot workspaces and where the panel is switched on |
| Every scenario F0, F1, F2 and C4 named (FC1, #6794) | — | **Customers:** run `evidence-gap-prevalence` and `evidence-chain-prevalence` again once a real workspace uses CRM or holds more evidence |
| Accepted quotes that never reached finance (FC2) | — | — |
| Sellers see an invoice's payment state and no amount (F5.H) | Tell the assistant's rules and the sales brief template what `FINANCE_ONLY` means. The answer carries the code today, and the rules do not explain it. Their text is tied to a paid evaluation, so it goes with the next one | — |
| An invoice ERP also issued is named, and blocks a second one until it is settled (F5) | — | — |
| The offline half of F3 (FC2), compared with the product's own count; what the product does itself is removed. F3's order 1: a request reopened after its file was imported is said on the data and on the work that stands on it | — | **People:** a GRC lead reads the F0 fixtures; three reviewers for the F2 study, and after it real workspaces to measure review time on; a finance reviewer for F5; an owner with an operator for F6; a controller, a tax lead and a payroll reviewer for F4's fixtures |
| The stop-and-reopen rehearsal, the switch drill and the shadow runs (FC2) | — | **Other work:** F3 on an audit firm that uses the product; real refusals in F5 on a real accounting provider |
| F4's first slice, run, and the six gaps it found, repaired. Its follow-up, a moved bill whose tax is not all claimed, is said as a warning. Tax that is not deducted has a way to the cost since 2 January 2027, and December waits for it | — | **People:** an accountant confirms the reading of the law, and says where the yearly correction of partial credit goes |
| History of links and mapping strength, and coverage on two dates, off by default | — | — |
| Both of NIS2's representations count in inherited coverage, coverage on two dates and the evidence-gap panel | — | — |
| A help guide for the evidence chain | — | — |
| The evidence chain's side doors, tested: search, the sales, pipeline and migration reports and exports, the owner's export and CRM's agent read tools return no gap code, no next step and no entry the asker may not open (`tests/integration/crm-evidence-chain-side-doors.test.ts`) | — | — |
| A counts-only production check of the evidence chain and of cut reads, `evidence-chain-prevalence`, compared with the chain's own answer by a test. It does not count `REVISION_NOT_RECONCILED`. It ran on 31 December and found no workspace with CRM | — | — |
| The F2 study kit, prepared; no person has done the study | — | — |

The programme covers three repositories. What each experiment measured, and why no shared library came of it, is in
Inkquisitor's [DECISION.md](https://github.com/RodnaPamet/Inkquisitor/blob/main/docs/reasoning/DECISION.md).

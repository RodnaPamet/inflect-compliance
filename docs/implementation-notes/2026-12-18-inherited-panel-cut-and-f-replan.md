# 2026-12-18 — The inherited-coverage panel names its cut; F3–F6 re-planned

**Commit:** branch `claude/inflect-panel-cut-replan` (Refs #6495)

## Design

A framework's Coverage tab shows "Coverage from your other frameworks"
(`InheritedCoveragePanel`), read from `?action=inherited-coverage`. Since #6495
the report carries `truncatedBy` beside `truncated` — which read stopped at its
bound, `MAPPING_EDGES` and/or `REQUIREMENTS` — and the Frameworks list already
shows one `TruncationBanner` per bound with that bound's limit. The panel still
read `truncated` alone and showed one generic notice, so the last place that
said "something was cut" without saying what was this one.

The panel now does what the list does: one `TruncationBanner` per cause in
`truncatedBy`, each with `INHERITED_REACH_CUT_CAP[cause]` and a sentence of its
own, in the bounds' order whatever order the payload lists them. A report that
is cut but names no cause (a response from before `truncatedBy`, or an empty
list) keeps the plain lower-bound notice, which states no limit.

The cause → message-key table was local to `FrameworksClient.tsx`. Both tables
now live in one client-safe module beside the bounds,
`src/lib/inherited-reach-cut-hints.ts`: the list's over `InheritedReachCut`
(three causes), the panel's over `InheritedReportCut` (two). Each is a
`Record` over its union, so a new cause fails `tsc` on both surfaces until it
is worded.

The second half is documentation: `docs/reasoning/ROADMAP.md` replaced its
single "F3–F6 blocked" line with a per-phase re-plan measured against
`origin/main`, and `docs/reasoning/Review.csv` records the new statuses and
this fix.

## Files

| File | Role |
| --- | --- |
| `src/lib/inherited-reach-cut-hints.ts` | New: the list's and the panel's cause → `frameworks.*` key tables |
| `src/components/frameworks/InheritedCoveragePanel.tsx` | One banner per cut; plain notice only for a cause-less cut |
| `src/app/t/[tenantSlug]/(app)/frameworks/FrameworksClient.tsx` | Reads the moved list table; behaviour unchanged |
| `messages/en.json`, `messages/bg.json` | `frameworks.detail.inherited.truncatedBy.{MAPPING_EDGES,REQUIREMENTS}` |
| `tests/rendered/inherited-coverage-panel.test.tsx` | Each cause alone, both, cause-less, whole; the mock reads dotted namespaces and `{cap, number}` |
| `docs/reasoning/ROADMAP.md` | Current state corrected; Done and Parked entries; the F3–F6 re-plan |
| `docs/reasoning/Review.csv` | F3–F6 statuses; the C4 edge-cap row's stale risk pointed at #6464 / #6495; a row for this fix |

## Decisions

- **Own message keys, not the list's.** The list's sentences speak about "its
  'partly covered from your other frameworks' count" on a row; the panel lists
  requirements, so a cut means requirements may be missing from the list and
  its counts are lower bounds. Reusing the list's keys would word the panel
  about a figure it does not show. The candidate-framework cap has no panel
  key: a single report cannot carry it.
- **The fallback is the old notice, not a capped banner.** The list's fallback
  is a `TruncationBanner` with the mapping-edge cap. On the panel a cut with
  no cause has two possible bounds of 2,000, and the house banner's lead line
  states a number; naming a limit the response did not name is the very
  thing this change removes, so the fallback keeps the notice that claims
  none.
- **Order is the bounds', not the payload's.** The panel filters the panel
  table's keys by `truncatedBy`, so two banners always read edges first, as
  the list does, and a cause the panel cannot word is ignored rather than
  rendered with a missing key.
- **One module of tables rather than one shared component.** The two surfaces
  differ in their fallback and their key sets; sharing the decision (cause →
  key) is the part that must not drift, and is all that moved.
- **F3–F6 re-plan, measured not assumed.** F3 (Audit) and F4 (ERP) are still
  blocked on models that do not exist; F5 (CRM handoff) is mostly unblocked by
  Business P06–P07, missing P13 and the ERP side; F6 is partly unblocked (the
  module grant, opt-out, outbox and role tables exist) but only the GRC / F2
  slice has anything to release. F5's first gate — a read-only evidence chain
  per invoice intent with each gap named — is described, and built only on
  the owner's go-ahead. Showing the mapping BFS's `depthLimited` is recorded
  as a product decision, since no route or page reaches the two reports that
  carry it.

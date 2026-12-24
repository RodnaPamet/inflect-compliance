# 2026-12-24: the evidence-gap panel says only what is true

Hardening package F2, from the review of the evidence-gap panel
(`2026-12-18-evidence-gap-panel.md`) and the projection behind it
(`2026-12-13-evidence-gap-projection.md`).

## What was wrong

1. **"No evidence gap" could be false.** The projection knew one sweep, retention.
   A second one, `evidence-stale-review-sweep`, moves approved evidence to
   NEEDS_REVIEW once its review date passes, and coverage then stops counting it. A
   control resting on such evidence was called safe, or left out of the list.
2. **One obligation was listed twice.** A tenant's links hang off one row of a
   framework (`ISO27001`, `5.15`) and the mappings land on the other
   (`ISO27001-2022`, `A.5.15`). Both were listed and counted, along with codes only
   the other row declares.
3. **Controls marked not applicable were reported**, and a framework whose only
   evidenced control was one of them read "No evidence gap".
4. **A cut read said "Showing the first 5,000 results"** over an empty panel, its
   Bulgarian could be read as "no gap recorded", and nothing was logged.
5. **A workspace with the switch off saw the feature**: a skeleton on every visit, an
   error card when the request failed. A failed refresh also replaced good data.
6. Long control names ran off a 360 px screen, here and in both neighbouring panels.
7. The help site mentioned neither the panel nor its switch.

## Design

```
evidence qualifying NOW
   ├─ archived or expired by B ───────────────┐
   ├─ kept at B, review date before B ──┐     │      B = now + 30 days
   └─ kept at B, no review needed ─┐    │     │
                                   ▼    ▼     ▼
control:   any of the first kind → safe
           else any of the second → REVIEW DUE     (reviewDue)
           else                   → LOSS           (controls)

both classes → ONE requirement-link read + ONE mapping read
             → impacts per class, one ROUTE per control
usecase:   projected requirement ─ resolveFamilyRequirementAliases ─▶ own requirement
           less (requirement, control) pairs the framework scopes out
```

**Routes.** `RequirementImpact` now carries one route for each control beside its single
witness. Collapsing two rows, or leaving a control out, can remove the control the
witness named; the usecase picks the witness again from the routes that remain, a
control's own link before a mapping, then the requested row before its twin.

**Not applicable** is read as the readiness report reads it: the link's override, else
the control's value. The projection drops such links in the query, so nothing is reached
through them, mappings included. The usecase then reads this framework's links for the
affected controls, collapses the two rows with `collapseLinksToOwnRequirements` (so the
requested row's answer wins when they disagree) and leaves out each pair marked not
applicable, and every pair of a control all of whose links here are. Without the last
rule a control scoped out of a framework came back through another framework's mapping.

**Status.** `REVIEW_DUE` joins the other four: no loss, but at least one control rests on
evidence whose review date passes by B. `GAPS` carries both lists. `NO_GAPS` needs both
to be empty.

## Files

| File | Role |
|---|---|
| `src/app-layer/services/evidence-gap-projection.ts` | The second class, `fallsDueForReview`, routes per control |
| `src/app-layer/repositories/EvidenceGapRepository.ts` | Review date; applicable links only; the framework's own requirements and links |
| `src/app-layer/usecases/framework/evidence-gaps.ts` | One row an obligation, scoping, `REVIEW_DUE`, the warning |
| `src/components/frameworks/EvidenceGapPanel.tsx` | Nothing until the answer says enabled; "Needs re-review"; "Not assessed" for a cut |
| `RequirementTraceabilitySheet.tsx`, `InheritedCoveragePanel.tsx` | Control names wrap |
| `messages/en.json`, `messages/bg.json` | The new and corrected sentences |
| `docs/user/guide/govern/framework-detail.md`, `docs/user/guide/admin/security.md` | The panel and its switch on the help site |

## Decisions

- **Evidence due for review is its own list** (owner decision, 2026-12-24). A scan writes
  "last run plus 30 days" as the review date, so evidence a healthy scan refreshes daily
  always falls due inside the window. Counted as losses, every such control would be
  reported as a gap for ever. The list says a regular scan clears it by itself.
- **The "Needs re-review" list never offers a review as the remedy.** Approved evidence
  cannot be sent for review, and approving it after its date leaves `nextReviewDate` in
  the past, so the next day's sweep takes it out again, on the single and the bulk path
  alike. The panel and the help site name what works: new evidence, or a new scan. A test
  holds the flow the text describes. Whether an approval should move the review date is
  open, and the owner's to decide, because it changes how evidence is reviewed
  everywhere.
- **An item both archived and due for review counts as archived.** A new scan does not
  bring it back.
- **Controls marked not applicable are left out per framework** (owner decision,
  2026-12-24). Such a control still appears in the tenant-wide projection's control list,
  reaching nothing, as a control linked to no requirement does.
- **A first request that fails shows nothing.** The page is a client component and only
  the answer carries the switch, so an error card would again advertise a feature most
  workspaces have off. The help page lists it as one reason the panel is absent.
- **The warning is the operator's signal.** `Evidence gaps not worked out: a read stopped
  at its limit` names the tenant, the framework, the reads and the cap. Reading less than
  the whole evidence set is left until it fires: the largest workspace measured holds a
  few hundred links against a limit of 5,000 items.
- **NIS2 through its library row is not listed.** Its two rows share no code, so the
  alias map has nothing to join, as in inherited coverage. The join the two mapping
  reports use is theirs alone.
- **Pack scope is not applied here.** `computeCoverage` leaves out requirements of packs
  a workspace did not choose; this panel still lists them. That is a separate package.

## Risk and rollback

No schema, permission or audit change, and nothing here writes. The response gains a
status and a field; its one reader ships with it, and a page open across the deploy keeps
its old answer until the next refresh, where an unknown status draws the heading alone.
To undo it, revert the commit, or turn the switch off for a workspace: the panel is off
by default and then computes nothing.

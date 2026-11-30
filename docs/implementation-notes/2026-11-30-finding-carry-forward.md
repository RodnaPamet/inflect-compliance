# 2026-11-30 — Reviewed findings carried into the next cycle (#6036, Step 7b)

## Design

Owner decisions 2026-11-30 (decision 8 in `docs/auditor-workspace-design.md`):
a finding the audit team reviewed stays in its cycle as Reviewed, and is copied
into the next cycle of the same framework as Open when that cycle is created.
Draft and Prepared findings stay behind, and the new cycle says how many.

```
createAuditCycle (one transaction)
  ├─ insert AuditCycle
  ├─ AUDIT_CYCLE_CREATED
  └─ carryReviewedFindingsForwardInTx
       ├─ previous cycle: same framework, live, newest created before
       ├─ its REVIEWED findings (≤ 500, read one past to know)
       ├─ skip any that already have a copy
       └─ per finding: create copy (Open, Draft, auditCycleId, carriedForwardFromId)
                       + risk links + FINDING_CARRIED_FORWARD
```

A cycle's findings are those attached to it directly (`Finding.auditCycleId`,
which only a copy has today) or raised in one of its audits
(`audit.auditCycleId`). Readiness scoring counts both.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/audit-readiness/carry-forward.ts` | The roll-forward, the previous-cycle rule, the unreviewed count |
| `src/app-layer/usecases/audit-readiness/cycles.ts` | Calls it on create; reports it on read |
| `src/app-layer/usecases/audit-readiness/scoring.ts` | Counts a cycle's directly attached findings |
| `src/app/t/[tenantSlug]/(app)/audits/cycles/[cycleId]/page.tsx` | The two notices |
| `src/app/t/[tenantSlug]/(app)/findings/{FindingsClient,FindingDetailSheet}.tsx` | A copy's cycle, and the link to its original |

## Decisions

- **In the cycle's own transaction.** A cycle never exists without the
  findings it should have inherited; a failed copy fails the creation, which is
  retried whole.
- **Copy, never move.** The original is the earlier cycle's record and is not
  touched.
- **What travels is what was found**: the title, description, type, severity,
  control and risk links. The client's remediation fields (assignee, owner, due
  date, root cause, corrective action) do not, and neither do the analysis or the
  review stamps. The copy starts its own review at Draft.
- **One copy per original**, by a skip in the code and the partial unique
  `Finding_tenantId_carriedForwardFromId_key` in the database.
- **Bounded.** At most 500 findings are carried per creation; the read takes one
  more to know when it was cut, and the result says `truncated`.
- **The counts are read, not stored.** The cycle page counts its copies and the
  previous cycle's unreviewed findings each time, so a finding reviewed later is
  reflected without bookkeeping.
- **Only a cycle created after this release inherits.** Nothing is backfilled
  into existing cycles.

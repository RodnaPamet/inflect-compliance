# 2026-11-30 — The audit team's review of findings (#6036, Step 7a)

## Design

The owner refined Step 7 on 2026-11-30 (recorded on #6036 and as decision 8 in
`docs/auditor-workspace-design.md`). When the product is used by auditors
alone, a finding raised in an audit is **prepared by one auditor and reviewed by
another**, beside its remediation status:

```
  DRAFT ──prepare──▶ PREPARED ──approve──▶ REVIEWED
    ▲                   │
    └──────return───────┘   (notes required)
```

| Rule | Where it is held |
| --- | --- |
| The moves, who may take them, the text freeze | `src/lib/finding-review.ts` (pure; the panel and the usecase both read it) |
| The writes | `usecases/finding-review.ts`, the only writer (`tests/guards/finding-review-single-write-seam.test.ts`) |
| Reviewer ≠ preparer | the usecase (403, `AUTHZ_DENIED`) and the CHECK `Finding_reviewer_is_not_preparer` |
| Reviewer ≠ assignee | the usecase (403, `AUTHZ_DENIED`), for everyone |
| Text frozen once Prepared or Reviewed | `updateFindingText` and `updateFinding` (409 `FINDING_TEXT_FROZEN`) |

A finding joins the track when `createFinding` raises it with an `auditId`; the
checklist Fail cascade goes through `createFinding`, so its findings join too.
`raisedByUserId` is written on every new finding.

The migration also adds `auditCycleId` and `carriedForwardFromId`, which Step 7b
writes when it copies Reviewed findings into the next cycle.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261130090000_finding_audit_review_track/` | Enum type, columns, CHECK, FK, partial unique |
| `prisma/fresh-db-schema-drift.expected.sql` | Group 3 now 43 column-scoped SET NULL FKs; `Finding.auditCycleId` added |
| `src/lib/finding-review.ts` | Moves, refusals, offered actions, text rules |
| `src/app-layer/usecases/finding-review.ts` | Prepare, review, text edit |
| `src/app-layer/usecases/finding.ts` | Joining the track; the freeze in `updateFinding`; `reviewPeople` on read |
| `src/app/api/t/[tenantSlug]/findings/[id]/{prepare,review,text}/route.ts` | Literal `requirePermission('audits.fieldwork')` |
| `src/app/t/[tenantSlug]/(app)/findings/FindingReviewPanel.tsx` | The review section of a finding's panel |

## Decisions

- **A new enum type, not a value.** `CREATE TYPE` plus nullable columns touches
  no running container, so this needed no two-deploy split, unlike
  `ChecklistResult.NOT_APPLICABLE` (#6052).
- **People are plain ids.** `raisedByUserId`, `preparedByUserId` and
  `reviewedByUserId` carry no foreign key, as `verifiedBy` does not: the record of
  a finding outlives the people it names, and an erasure must not be blocked by
  it. The panel resolves names on read and shows "a former member" otherwise.
- **`carriedForwardFromId` is a plain id too.** Purging an original must neither
  block on nor cascade into its copy; the partial unique holds one copy each.
- **`auditCycleId` is the composite, column-scoped SET NULL FK** that
  `Audit.auditCycleId` uses, so it is drift-gate residue like that one.
- **Compare-and-set, not a lock.** Each write claims the row only if its state,
  preparer and assignee are what the refusal checked, so a concurrent review or a
  reassignment cannot slip past the segregation rule.
- **The text route takes the fieldwork key alone.** A register editor already has
  `PUT /findings/:id`; giving the text route `findings.edit` as an alternative
  would have let a custom role that withholds `findings.edit` but holds fieldwork
  edit any Draft finding.
- **The freeze binds everyone.** A prepared finding is reviewed as written, and a
  reviewed one is its cycle's record. The remediation fields (assignee, due date,
  status) stay editable, because they belong to the other track.
- **Every panel button is secondary.** The repo-wide primary-button count sits at
  its ceiling.

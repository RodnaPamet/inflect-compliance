# 2026-11-29 — A workpapers page, and the Auditor role reads workpapers

Step 5 of the auditor programme (#6029, issue #6034).

## Design

No page listed or opened the auditor agent's workpapers: only the MCP tool
`list_audit_workpapers` and internal audit's review sheet (one sampled
workpaper at a time) read them. Owner decision (2026-11-29, decision 1): the
Auditor reads them, for reliance review.

```
AUDITOR  audits.workpaper_view = true            (permissions.ts)
GET /api/t/:slug/audits/workpapers               listAuditWorkpaperPage  (cap 200, one past it → truncated)
GET /api/t/:slug/audits/workpapers/:id           getAuditWorkpaperDetail (record + narrative + agent)
    both: requirePermission({ keys: [audits.manage, audits.workpaper_view], mode: 'any' })
/t/:slug/audits/workpapers                       EntityListPage, a row opens the detail
/t/:slug/audits/workpapers/:id                   EntityDetailLayout + <WorkpaperRecord>
src/components/audits/WorkpaperRecord.tsx        the record view, shared with the review sheet
```

## Files

| File | Role |
| --- | --- |
| `src/lib/permissions.ts` | AUDITOR holds `audits.workpaper_view` |
| `src/app-layer/usecases/audit-workpaper.ts` | The page's list (capped, flagged) and detail reads |
| `src/app/api/t/[tenantSlug]/audits/workpapers/**` | The two GET routes |
| `src/components/audits/WorkpaperRecord.tsx` | The record view, moved out of the review sheet |
| `src/components/audits/workpaper-labels.ts` | Words for a workpaper's codes, moved with it |
| `src/app/t/[tenantSlug]/(app)/audits/workpapers/**` | The list and detail pages |

## Decisions

- **The view key, not `audits.manage`.** The Auditor reads and manages nothing;
  `audits.workpaper_view` is the read half that exists for exactly this. The
  stamp and independence rules ("the auditor is not the auditee") read other
  things and are untouched.
- **Stored custom roles keep `DERIVED_FROM`.** A custom role saved before the
  view key existed takes it from its own `audits.manage`, never from its base,
  so a pre-split AUDITOR-based custom role does not silently gain the read. A
  role saved since states it.
- **New reads beside the old ones.** `listAuditWorkpapers` keeps its array
  shape for its existing callers; the page reads `listAuditWorkpaperPage`, which
  reads one past the cap so "200 workpapers" is told from "the first 200 of
  more" (invariant 5).
- **One record view.** The review sheet and the detail page render the same
  component, moved to `src/components/audits/` because a route directory is not
  a module another surface imports from. Its test ids take a prefix, so the
  review sheet's existing tests read it unchanged.
- **The narrative function is not moved.** `narrativeOfWorkpaper` was already
  exported from `audit-workpaper-narrative.ts`; the detail read imports it.

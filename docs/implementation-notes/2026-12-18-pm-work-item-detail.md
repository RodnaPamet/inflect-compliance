# 2026-12-18 — The PM module's work-item detail (A3b)

## Design

The detail is one component, `WorkItemDetail`, rendered by the item's page
(`/pm/work-items/<key>`, read by key on the server through
`getWorkItemByKey`) and by `WorkItemSheet`, which a list row opens. Every
read goes through the data folder (`use-work-item-collab.ts`: the item and
its comments, watchers, relations, links and activity), every write through
`useWorkItemMutations` or `useWorkItemCollab`, each sending `If-Match` where
the route takes a version.

## Files

| File | Role |
|---|---|
| `src/components/pm/work-items/WorkItemDetail.tsx` | the detail: header, properties, description, panels |
| `src/components/pm/work-items/WorkItemSheet.tsx` | the detail in a sheet over the list |
| `src/components/pm/work-items/detail/collab-panels.tsx` | comments, activity, relations, links, watchers |
| `src/components/pm/work-items/detail/SubItemsPanel.tsx` | sub-items |
| `src/components/pm/work-items/detail/draft-basis.ts` | the title draft's basis |
| `src/components/pm/work-items/data/use-work-item-collab.ts` | the reads and the collaboration writes |
| `src/app/t/[tenantSlug]/(app)/pm/work-items/[workItemKey]/` | the page and its loading state |
| `src/app-layer/usecases/pm/work-item-collab.ts` | comments answer their affordances |

## Decisions

- Comments carry `affordances` from the server rather than the panel
  restating the author-or-admin rule, so the button and the usecase cannot
  disagree.
- The description stays a plain textarea until A12 ports the editor; the
  server keeps it as an item-text document by its lines either way.
- The sheet and the page share one component, so a fix to one cannot miss
  the other.

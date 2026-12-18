# 2026-12-18 — the PM module's work-item list (A3a)

## Design

The first of A3's four parts: the client data layer, the list and the create
dialog, ported from Islestone's 2.3 views and cut to what A1 and A2 built.

- The server pages read `pmWorkItemPageContext` (context, view configuration
  and affordances) and hand them to `WorkConfigProvider`; the client never
  asks a role.
- `useWorkItemList` reads cursor pages of `GET /pm/work-items` through
  `useSWRInfinite` and registers with `work-item-cache.ts`; a mutation places
  the changed row in every mounted list, and the server's answer replaces it.
- `useWorkItemMutations` is the one write path: optimistic, `If-Match` on a
  versioned write, rollback on a refusal, the undo toast for deletes.

## Files

| File | Role |
|---|---|
| `src/lib/pm/work-items/types.ts` | Client-safe shapes |
| `src/lib/pm/data/api-client.ts` | `pmSend` with `If-Match` |
| `src/lib/pm/server/work-item-pages.server.ts` | The pages' server read |
| `src/app-layer/usecases/pm/work-item-views.ts` | Configuration, roster, affordances |
| `src/app/api/t/[tenantSlug]/pm/members/route.ts` | The roster route |
| `src/components/pm/work-items/data/*` | Filters, cache, list query, configuration, mutations |
| `src/components/pm/work-items/*` | The view, pickers, badges, columns, filters, the create dialog, the projects list |
| `src/app/t/[tenantSlug]/(app)/pm/{work-items,projects}/**` | The pages |

## Decisions

- Components live in `src/components/pm/` (the map's placement), pages under
  `(app)/pm/`.
- The board and the detail sheet are later parts (A3b, A3c), so a row opens
  nothing yet; the list's row checkboxes carry the bulk actions.
- The description is a plain textarea until the item-text editor (A12): the
  API takes a string and keeps it as a document by its lines.
- Filters reuse this repository's `useFilterContext` with `serverFilters`,
  which is how CRM's lists read the address on the first render.

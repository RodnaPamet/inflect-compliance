# 2026-12-30 — The command palette finds CRM's records

**Commit:** `feat(search): find CRM's customers, contacts, leads and deals in the command palette`

## Design

CRM had a search of its own and the palette did not ask it (#6957). It now joins as Islestone
did: the manifest's `search` names the provider `crm.search.quick`, and
`GET /crm/search/quick` answers it with a `ModuleSearchAnswer`. The palette draws a group per
kind and knows nothing else of CRM.

`quickSearchCrm` is `searchCrm` with five hits per type, turned into links, so the palette and
the CRM page cannot show different records to one person. `searchCrm` also finds deals now, by
their own title, under `visibleDealWhere`.

ERP has no search to join with. #6957 stays open for it.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/crm/search.ts` | Deals, and `quickSearchCrm` |
| `src/app/api/t/[tenantSlug]/crm/search/quick/route.ts` | The palette's route |
| `src/lib/search/module-search.ts` | The provider, `MODULE_SEARCH_PERMISSION`, `meta.moreHref` |
| `src/components/command-palette/PaletteScopeBridge.tsx` | Publishes which modules are asked for this person |
| `src/components/command-palette/ModuleSearchResults.tsx` | The row that opens the module's own page |

## Decisions

- **The palette does not ask for somebody the route would refuse.** A refusal writes an
  `AUTHZ_DENIED` row, and an auditor or a warehouse worker would write one per pause in their
  typing. The route still asks `crm.view` of every request.
- **A cut is said.** `meta.moreHref` is set only when a type held more than five, and leads to
  the CRM page, which now asks for its most, 25 per type.
- **The palette says Customers and Contacts, the CRM pages Accounts and People.** Outside CRM
  "Accounts" reads as sign-in accounts. The user guide names both.
- **No index for deal titles.** A substring search over 100,000 deals of one workspace took
  14 ms.

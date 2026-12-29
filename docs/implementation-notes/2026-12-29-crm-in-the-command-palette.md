# 2026-12-29 — CRM's records in the command palette

**Commit:** `feat(crm): the command palette finds accounts, people and leads`

## Design

The palette asks each module a person holds for its own hits
(`src/lib/search/module-search.ts`). Islestone answered; CRM did not, so a
customer's name typed into the palette found nothing in a workspace with CRM,
though CRM has a search of its own. Now `crm.search.palette`
(`GET /api/t/<slug>/crm/search/palette?q=`) answers with that same search:
accounts, then people, then leads, five of each.

```
palette ── q ──▶ /crm/search/palette ──▶ searchCrmForPalette ──▶ searchCrm
        ◀─ hits (title, subtitle, address of the page) ─┘   (scope, hashes, private records)
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/crm/search.ts` | `searchCrmForPalette`: CRM's search in the palette's shape |
| `src/app/api/t/[tenantSlug]/crm/search/palette/route.ts` | The provider's route, `crm.view` |
| `src/lib/search/module-search.ts` | CRM in the map of providers; `modulesSearchedBy` |
| `src/lib/palette/palette-scope.ts`, `PaletteScopeBridge.tsx` | The modules whose search answers this person |

## Decisions

- **The palette never asks for somebody who is sure to be refused.** A refused
  route writes `AUTHZ_DENIED` into the audit trail, and the palette asks at every
  pause in the typing. An auditor of a workspace with CRM has no `crm.view`, so
  each word they looked up would have been an entry. The layout knows the
  person's keys and publishes the modules to ask.
- **One route more, not a second shape on CRM's own.** `/crm/search` answers
  CRM's page, with statuses and how each hit matched.
- **No contact detail and no "matched by"**: a hit is the record's name and the
  address of its page. CRM's search page says the rest.
- **ERP still has no search** (#6957).

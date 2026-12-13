# 2026-12-13 — CRM screens (Inflect Business P03.2b)

**Commit:** see the pull request that adds this note.

## Design

P03.2a put the seller API in front of CRM's records. This step replaces the
P01.3 preview (a synthetic account list) with the screens the plan asks for:
a lead inbox, a customer list, global CRM search and an account profile with
People, Timeline, Deals and Documents tabs, plus a lead page with conversion
and a person page.

```
server page ── getTenantCtx ── usecases/crm/* (the API's own) ── first page / record
     │
     └─ client island ── useTenantSWR(<the same API path>) ── /api/t/:slug/crm/…
                         crmSend(…, version) for every change
```

| Page | Reads | Writes |
| --- | --- | --- |
| `crm` (home) | `getCrmOverview` | none |
| `crm/leads` | `listCrmLeads` (status, queue, name) | new lead |
| `crm/leads/[leadId]` | `getCrmLead`, timeline, `…/matches` | qualify, assign, disqualify, convert, note |
| `crm/accounts` | `listCrmAccounts` (status, name) | new account |
| `crm/accounts/[accountId]` | `getCrmAccount`, timeline | edit, identifier add and verify, add person, note |
| `crm/people/[personId]` | `getCrmPerson`, timeline | edit, note |
| `crm/search` | `searchCrm` | none |

## Decisions

- **The server reads the first page with the API's usecase, for the URL's
  filters, and the browser asks the API with the same path.** The list's path
  builders (`accountListPath`, `leadListPath`) are shared by the page and the
  island, so the first page paints at once and a later filter change reads
  the server again. A filter is never applied in the browser over a page,
  because a page is not the population.
- **Conversion matches in the plan's order.** An account carrying the lead's
  company number VERIFIED is offered first and chosen by default
  (`defaultAccountChoice`); name similarity and a shared address or number
  are listed with their reason and never chosen for the person converting.
  The lead keeps its link to what it became. A repeated conversion returns
  the first result, as the usecase does.
- **The home counts only what the caller may open.** `getCrmOverview` uses the
  lists' own visibility wheres. The review queue (open leads with no owner)
  is counted only for `crm.team_manage` and is `null` for anybody else, so a
  seller is never told "0 unassigned" about a queue they cannot see.
- **`OPEN` is a list status** (new and qualified), so the inbox opens on the
  leads that still need work, and the home links to it.
- **Edit affordances are computed on the server the way the usecase decides
  them**: `crm.accounts_manage`, and for a PRIVATE record its owner alone.
- **Deals and Documents are empty states.** Deals arrive with P04's
  pipeline; the tab says so rather than inventing a model ahead of it.
- **Search stays a CRM page.** Feeding CRM into the product's global search
  needs a seam in the module-boundary rule, which another piece of work owns.
- **One form adds and edits each record kind** (`AccountFormModal`,
  `PersonFormModal`). `primary-secondary-ratio` has no headroom: the four
  dialogs' saves are paid for by four inline submits elsewhere, and the
  lists' and lead page's triggers, which only open a dialog, are secondary.
- **The screens keep their own copies of the status and reason lists**,
  because a client module may not import a usecase.
  `tests/unit/crm/screen-value-lists.test.ts` holds them equal to the
  server's enums.

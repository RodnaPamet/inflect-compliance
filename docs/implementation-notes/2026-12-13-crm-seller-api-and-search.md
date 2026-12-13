# 2026-12-13 — CRM seller API and search (Inflect Business P03.2a)

**Commit:** see the pull request that adds this note.

## Design

P03.1a built CRM's records and usecases with no route. This step puts the
seller's API in front of them and adds CRM's own search. The pages still show
the P01 preview; P03.2b replaces them with the lead inbox, the customer lists
and the account profile, reading these routes.

```
/api/t/:slug/crm/<…>  ── requirePermission('crm.<key>')
                           getTenantCtx: module gate (404 without CRM) → key (AUTHZ_DENIED)
                         ── strict zod body / stripped query (seller.schemas.ts)
                         ── usecases/crm/* (each asks assertCrm again, plus visibility)
```

| Area | Templates | Key |
| --- | --- | --- |
| Accounts | `accounts`, `accounts/[accountId]`, `…/identifiers`, `…/people`, `…/timeline` | view to read, accounts_manage to write |
| Identifiers | `identifiers/[identifierId]/verify` | accounts_manage |
| People | `people`, `people/[personId]`, `…/timeline` | view / accounts_manage |
| Leads | `leads`, `leads/[leadId]`, `…/assign`, `…/qualify`, `…/disqualify`, `…/convert`, `…/matches`, `…/timeline` | view to read, leads_manage to work, team_manage to assign, accounts_manage to convert |
| Search | `search` | view |
| Consent | `consent/withdrawals`, `consent/eligibility` | view |
| Forms | `forms`, `forms/[formId]`, `…/versions`, `…/status` | forms_manage |

`searchCrm(ctx, q, { perType })` reads accounts, people and leads separately,
each through the visibility where its list uses:

- a name by `contains` on the folded key (`nameKey`, `personNameKey`,
  `companyNameKey`), so any case, any script, accents folded; two characters
  at least;
- an address or a phone number only whole, by its keyed lookup hash
  (`crmEmailHash` / `crmPhoneHash`); a fragment never matches, and a hit never
  carries a contact detail or a hash;
- a company number (four or more letters and digits, at least one digit), with
  and without a two-letter prefix, exactly against verified identifiers and a
  lead's company number, inside the workspace only;
- each type reads `perType + 1` rows and reports `truncated`.

## Files

| File | Role |
| --- | --- |
| `src/app/api/t/[tenantSlug]/crm/**/route.ts` | 24 route files: parse, one literal `requirePermission`, call a usecase |
| `src/app-layer/schemas/crm/seller.schemas.ts` | The request bodies (strict) and list queries (stripped) |
| `src/app-layer/usecases/crm/search.ts` | CRM's own search |
| `src/app-layer/usecases/crm/leads.ts` | `assertSameLeadReplay`: a key replays only the same person's same lead |
| `src/app-layer/usecases/crm/intake-forms.ts` | `publishCrmIntakeForm` takes the definition as unknown and parses it itself |
| `src/lib/modules/crm/manifest.ts` | `apis` lists every template on disk |
| `tests/unit/crm/seller-routes.test.ts` | Every handler: 403 without its key, reaches its usecase with it, refuses forged fields |
| `tests/integration/crm-search.test.ts` | Scripts, visibility, whole-contact matching, company numbers across workspaces, truncation, CRM off |

## Decisions

- **One key per route, the most specific one.** Reading is `crm.view`
  everywhere; writing asks the key of the thing written. Converting a lead
  asks `accounts_manage`, because it creates or attaches the customer, and the
  usecase still requires the caller to be able to see and work the lead.
- **Forged fields are refused, not stripped.** A body is `.strict()`, so a
  `tenantId`, `createdByUserId` or `source` answers 400. Stripping would answer
  200 to a request that believed it set them. List queries are `.strip()`,
  since unknown query parameters are common and set nothing.
- **A seller's idempotency key replays only the same thing.** CRM.md asks that
  a repeated key with identical input return the recorded result and changed
  input be rejected. The P03.1a insert returned the first lead for any input
  under the key, which also let one seller read another's lead by guessing the
  key. Now the recorded row's author, names, contact hashes, company number
  and enquiry are compared with the request; any difference is 409
  `CRM_LEAD_KEY_REUSED`. The key comes from the body, else the
  `Idempotency-Key` header, and a replay answers 200 rather than 201.
- **Search is CRM's, not the product's yet.** The legacy global search lives in
  `usecases/search.ts`, which may not import module code. Joining CRM to it is
  a seam in the module-boundary rule, owned by the thread that maintains those
  checks; until then CRM pages search through `crm/search`.
- **Contact details match whole or not at all.** A partial match on an address
  would need the plaintext or a searchable index over it, and the columns are
  encrypted with keyed hashes for exactly that reason.
- **The Deals tab waits for P04.** The account read returns no deals; the
  pipeline is the next phase.

# 2026-12-12 — Inflect Business P00: module ownership map and legacy access baseline

**Commit:** the Inflect Business P00 pull request (follows #6335)

## Design

Inflect Business (CRM + ERP) is being added to this application as modules
beside GRC and Audit. P00 is the planning phase: before any CRM or ERP code,
record who owns every existing resource and what every legacy workspace can
reach, in a form a test holds.

```
docs/inflect-business/ownership-map.json   ── curated, one owner per root,
            │                                  door, role, job, model
            ▼
tests/helpers/module-ownership.ts          ── reads the checkout: routes (root and
            │                                  template and method), roles, jobs,
            │                                  models; computes each decision
            ├──► tests/unit/module-ownership-map.test.ts
            │      map == disk, both directions; CRM/ERP own nothing;
            │      reserved roots empty; map agrees with the audit edition;
            │      the audit-edition-only refusals exist where named and
            │      every entry calls them; every file that reads the
            │      edition is classified
            └──► tests/unit/legacy-edition-access-baseline.test.ts
                   computed == docs/inflect-business/legacy-access-baseline.tsv
```

The map is keyed by route root (first segment, two under `admin`), where a
module owns a register. The baseline is keyed by route template and HTTP
method, so every new route and every new method is a new row: a route under a
root every legacy workspace reaches cannot arrive unseen.

## Files

| File | Role |
|---|---|
| `docs/inflect-business/ownership-map.json` | One owner (PLATFORM, GRC, AUDIT, CRM, ERP) per route root, side door, role, job, schema file and model override; `routeOverrides` for a route that differs from its root |
| `docs/inflect-business/legacy-access-baseline.tsv` | Generated: one decision per page, per method of each API route, per door and per role, for ungrouped, Compliance and audit-firm workspaces |
| `tests/helpers/module-ownership.ts` | Population, keys, decisions, serializer |
| `tests/helpers/edition-side-doors.ts` | The side-door table, moved out of `edition-route-walk.test.ts` so both tests read one copy |
| `tests/unit/module-ownership-map.test.ts` | Holds the map to the checkout |
| `tests/unit/legacy-edition-access-baseline.test.ts` | Holds legacy access to the archive; `it.todo` for the explicit-empty, CRM only, ERP only and Business profiles |
| `docs/inflect-business/*.md` | The P00 decisions: contracts, journeys, acceptance cases, НАП responsibilities |

## Decisions

- **The pure rule, not a second middleware walk.** The baseline reads
  `editionAdmitsTenantPath` and its siblings directly. `edition-route-walk`
  already proves the edge, the context builders and the layout apply that rule
  over every route, so walking the middleware again would add time and no
  coverage.
- **Stricter gates are read, not assumed away.** Five code paths refuse every
  workspace outside the audit edition, which the Compliance rule alone would
  read as admitted: the Client's context, the Client people usecase, the firm
  client-team usecase, copying evidence requests forward and the request
  status bells. Each is named in `AUDIT_EDITION_ONLY_GATES` with the function
  that holds the refusal, the entry points that must call it, and how a route
  reaches it; the baseline applies it per route, or per method where only
  some methods reach it. The map test holds the comparison and its throw
  together inside that function, so emptying the throw fails it, and holds
  each entry point to the call, so bypassing it fails too. A condition
  rewritten to be always false is not caught by text; each usecase's own
  suite holds the behaviour, and the client team's now pins `NOT_IN_EDITION`
  for all three verbs.
- **The census covers every reader of the edition, not a guess at refusers.**
  The second review found three of those five refusals missing from the first
  list, and the third found that a census of files that "read the edition and
  refuse" missed role writers whose refusal is a return value. So every file
  in `src/` outside the edition module that reads the edition at all (an
  import from it, an `edition` member, its refusal code, a comparison with
  `'AUDIT'`, an edition hook) is listed in `EDITION_READERS` with its kind,
  77 files today. The map test fails on one that is not, so nothing starts
  deciding by the edition unclassified. It surfaced that search, the
  notification list, the sidebars and the command palette drop links the
  edition rule refuses.
- **Rule 3 applies per route, both ways.** A route with a method only the
  audit edition admits belongs to Audit even under a GRC root;
  `routeOverrides` records the three (copy forward, the status-bell switch,
  the organization's client team), and every Audit route must have such a
  method.
- **UNGATED is its own value.** A flat route that builds no workspace context,
  or a public page, is not decided by the edition. Recording it as ADMIT would
  claim an edition answer that does not exist.
- **A row is an upper bound.** Role rules and per-workspace switches (process
  canvas, agent switches, Managed Agents) only narrow; "legacy access expands
  silently" needs the upper bound.
- **Per-route, per-method rows cost a regeneration per new route.** That is
  the point: the first review showed a root-keyed baseline could not see a CRM
  report added under `reports`, and the second that a template-keyed one could
  not see a new method on an existing route. Every page and route handler
  under `src/app` counts, the four `.well-known` handlers included, and a
  special file in a non-canonical extension (`route.js`) is refused, because
  the side-door table names `route.ts`.
- **A baseline records; the map judges.** The first computation recorded the
  audit firm's Client API as refused. That was a defect (every Client page
  called an API the edition refused), fixed in its own pull request (#6335).
- **External auditors are GRC shared with Audit.** They, their grants,
  evidence requests and the request reminder job run in Compliance workspaces
  too; only what the Client namespace holds is Audit's alone.
- **Reserved-root rows are archived as ADMIT.** `crm` and `erp` read
  `ADMIT ADMIT REFUSE` today because Compliance admits every path. Archiving
  the hole makes P01's gate visible as an eight-row diff (four probe rows per
  reserved root).
- **Regeneration cannot happen in CI.** `UPDATE_LEGACY_ACCESS_BASELINE=1` is
  ignored when `CI` is set, so the archive only moves in a reviewed diff.
- **The new profiles are BLOCKED, not faked.** No grant model exists; their
  cases are `it.todo` and recorded BLOCKED in the review record.

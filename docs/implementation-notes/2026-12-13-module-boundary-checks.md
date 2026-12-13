# 2026-12-13 — PR checks that keep the module boundaries

Inflect Business adds CRM and ERP modules to this repository beside the legacy
code (GRC, Audit, Platform), and each module must run alone. P00 (#6347) mapped
every route, job, schema file, role and side door to an owner and archived what
each legacy workspace profile reaches. This change adds the checks that keep
the code honest to that map as the phases land.

## What was already in place

The required checks on `main` are Lint, Typecheck, Test, Build, Security,
Ratchets and Change class. Before this change they knew nothing about modules.
P00 added two Jest suites: every route, job, schema file, role and side door is
in `docs/inflect-business/ownership-map.json` (`tests/unit/module-ownership-map.test.ts`),
and the access baseline is current (`tests/unit/legacy-edition-access-baseline.test.ts`).
Neither looks at code: a CRM file could import a GRC usecase, write a GRC table,
or hold a foreign key into an ERP model, and every check stayed green.

## Design

Five checks, each at the layer that can see its subject:

| Check | Where | Holds |
| --- | --- | --- |
| `local/module-boundaries` | ESLint (Lint job) | imports: a module reaches another only through its contract; a contract imports none of its own internals; legacy code imports no module code but through a listed seam; a module imports from `src/app-layer/` only the platform list |
| `module-data-access` | guardrail (Ratchets) | Prisma delegate calls and raw SQL: module code touches its own and Platform models, reads (never writes, never raw) a model shared with it; legacy code touches no CRM or ERP model |
| `module-schema-relations` | guardrail | foreign keys: a CRM or ERP model points only at its own, Platform, or a GRC/Audit model shared with it, never by cascade; CRM and ERP never point at each other; a legacy model never points at a module model |
| `module-route-placement` | guardrail | a route's path and its owner in the map agree both ways; a schema file is owned by CRM or ERP exactly when it is named for it; a job is owned by CRM or ERP exactly when its name starts `crm-` or `erp-` |
| Change class | workflow step | the files that decide module access are SIGNIFICANT; a widened legacy-access row is declared in the PR body; a module row that a PR adds or widens never admits a profile without the module |

One rule decides which module a path belongs to, in
`eslint-rules/module-boundaries.js`, read by the rule, the guardrails and the
widening script: a path segment equal to `crm`/`erp` or starting `crm-`/`erp-`.
Every other path is legacy, so misplaced code is legacy to every check and can
reach neither a module's internals nor its tables. The system is closed rather
than listed.

Ownership of models comes from the map (`schemaFiles` plus `modelOverrides`),
never from a list in the checks, so the phase that adds `prisma/schema/crm.prisma`
and registers it is all it takes for the guards to start judging it.

## Files

| File | Role |
| --- | --- |
| `eslint-rules/module-boundaries.js` | the shared scope: module of a path, seams, app-layer grants, specifier resolution |
| `eslint-rules/rules/module-boundaries.js` | the import rule |
| `eslint-rules/__tests__/module-boundaries.test.ts`, `module-boundaries.config.test.ts` | RuleTester cases, and planted files linted with the real config |
| `tests/helpers/module-boundaries.ts` | model ownership, the AST scan of data access, the judgements |
| `tests/guardrails/module-data-access.test.ts`, `module-schema-relations.test.ts`, `module-route-placement.test.ts` | the three guardrails, each with fixtures proving its rule |
| `scripts/check-legacy-access-widening.mjs` | the widening gate, self-tested |
| `scripts/check-significant-change-analysis.mjs` | module-access paths added to `SIGNIFICANT_PATHS` |
| `.github/workflows/ci.yml` | two steps in the `Change class` job |

## Decisions

- **No new required check.** Every check rides a job that is already required
  (Lint, Ratchets, Change class). A new job would need a ruleset change, and an
  unrequired one is a check that can be red while a PR merges.
- **Imports in ESLint, data and schema in guardrails.** An import is a syntax
  fact an AST rule holds through renames and reformatting. Which table a call
  reaches needs the schema and the map together, which a lint rule should not
  load, so the scan is a Jest guardrail over the TypeScript AST, with its
  population counted (files, reads, writes, raw sites) so a scanner that stopped
  seeing calls fails rather than passes.
- **Both grant lists are empty.** `LEGACY_DATA_GRANTS` and `RELATION_GRANTS`
  exist for a reviewed exception, each entry with its reason, and a stale entry
  fails. Today nothing needs one.
- **A shared model is read-only to the module it is shared with**, and never
  through raw SQL, because raw SQL bypasses the tenant filter the delegate
  carries in defence-in-depth.
- **Widening is declared; new legacy rows are not.** A new GRC route inherits
  its prefix's edition rule, and a required list for every new route would be
  noise. A row that moves towards admission for an existing profile is the
  security-relevant change, and the baseline's own header already asks for the
  reason row by row.
- **The module leak is judged on what the PR changed.** The reserved-root probe
  rows read ADMIT until P01's gate lands. Failing every PR that touches the file
  for them would block unrelated work, so a module row fails only when the PR
  adds or widens it. The absolute invariant (every module row refuses every
  legacy profile) belongs with P01's gate, once it is true.
- **The comparison is against the merge base**, not the base branch's tip, so
  a stale branch does not read as undoing what `main` changed since.
- **An unclassified profile column fails.** A new profile column (a CRM
  workspace, say) changes which rows may admit it; reading it as legacy or as
  all-modules would each be a guess.

## Left to the phases

- Permission keys, MCP and assistant tools, API-key scopes and search providers
  are unmapped until P02, which owns their defaults (and U20's explicit payroll
  permission).
- Where a job's executor lives is not checked; the job's name is.
- `src/lib/**` outside `src/lib/modules/` is shared infrastructure and is not
  boundary-checked. A module's data access is the stronger line.
- Isolation inside ERP (payroll from the rest of accounting) is a permission
  question for P22–P24, not a path rule.

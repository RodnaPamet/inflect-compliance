# Inflect Business

> **Status: living design** — phase P00 (map the four modules) is in this
> folder: an ownership map and a legacy access baseline, both held by tests,
> and the decisions P01 and later phases build on. P01.1 added the module
> registry and the deny-by-default module gate; no CRM or ERP route exists yet.
> See "Current state (true today)" for what P00 delivered and "Roadmap (future
> direction)" for the phases after it.

Inflect Business adds CRM and ERP to this application as modules a workspace
can hold separately, beside the two that exist: GRC (Inflect Compliance) and
Audit (Infleqt Audit). Business is the CRM plus ERP bundle. It is one
application with one database, identity and worker; there is no second app.
The standalone groovy.one CRM stays a separate product with no runtime
dependency in either direction.

## Current state (true today)

| Document | What it answers |
|---|---|
| [ownership-map.md](ownership-map.md) | Which module owns each route root, side door, role, job and model, and what the gates admit for each legacy workspace profile, route by route ([ownership-map.json](ownership-map.json), [legacy-access-baseline.tsv](legacy-access-baseline.tsv)) |
| [module-contracts.md](module-contracts.md) | Grants, the module switcher, isolated navigation, external books, and what the modules may assume about each other |
| [journeys.md](journeys.md) | The two published lead-to-invoice journeys, the standalone CRM journeys used as acceptance references, and the video exclusion |
| [acceptance-cases.md](acceptance-cases.md) | Acceptance cases and rollback owners for both legacy profiles, CRM only, ERP only and the bundle |
| [nap-responsibilities.md](nap-responsibilities.md) | Taxpayer, issuer, filer and outlet kept apart; each direct-submission claim classified by evidence |

The tests that hold the two data files:

```bash
npx jest tests/unit/module-ownership-map.test.ts tests/unit/legacy-edition-access-baseline.test.ts
```

The module gate and registry (P01.1, `src/lib/modules/`) are held by:

```bash
npx jest tests/unit/module-gate.test.ts tests/unit/module-registry.test.ts
```

### Open decisions

| Id | Question | Needed by | Fallback in force |
|---|---|---|---|
| U01 | Which views and actions does a signed-in role have in the reference product? | P00 (stays open) | Reference labelled public; Inflect defines its own permissions |
| U02 | Is a sales order mandatory before invoicing? | P06 | Manual handoff with finance review |
| U16 | Which module combinations may launch together? | P00 proposes the fallback ([module-contracts.md](module-contracts.md)); the owner approves it before any combination is enabled, first at P10 | Separate CRM, ERP, GRC and Audit workspaces; Business only after contract tests pass |

### Decided

The owner answered these on 2026-12-12, each with the recommended option. The
phase named applies the answer.

| Id | Question | Applied by | Decision |
|---|---|---|---|
| U19 | Where do pre-production tests run? | P01, P13 | No staging deployment. Pre-release work runs behind feature flags in production, switched on only for internal workspaces, with every external effect off |
| U20 | Do OWNER and ADMIN see payroll and bank data by default? | P02 | No. Payroll and bank keys are off for OWNER and ADMIN until granted explicitly, and the grant is audited |
| U21 | Which retention period applies to each ERP record? | P14 | The statutory minimums: accounting registers, statements and tax documents 10 years, payroll records 50 years; every other record is purged 90 days after soft deletion, as today |
| U22 | Is ERP HR the source of record, or does an HRIS stay authoritative? | P22 | The HRIS stays the record for `Employee`. ERP employment links to it by id, read-only, and never writes `Employee.status` |

P00 depends on none of U19 to U22.

## Roadmap (future direction)

| Phase | Scope |
|---|---|
| P01 | Module manifests and the deny-by-default module gate (P01.1, done); `crm` and `erp` roots and navigation |
| P02 | Policy mode and module grants, payroll and bank permission keys |
| P03–P13 | CRM, ending with the CRM-only release on external books |
| P14–P26 | ERP: accounting, VAT, close, SAF-T, finance, HR and payroll, inventory |
| P27 | Native books cutover and the ERP release |

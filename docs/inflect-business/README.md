# Inflect Business

> **Status: living design** — phase P00 (map the four modules) is in this
> folder: an ownership map and a legacy access baseline, both held by tests,
> and the decisions P01 and later phases build on. P01 added the module
> registry, the deny-by-default module gate, the module switcher and one
> synthetic CRM and ERP slice that no workspace reaches without a grant.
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
| [module-events.asyncapi.json](module-events.asyncapi.json) | Every event a module writes to its outbox, by name and version, as an AsyncAPI 3.0 document generated from `src/lib/modules/<module>/events.ts` (D16, D17) |
| [module-shared-tables.json](module-shared-tables.json) | Every Platform or shared table each module's code reads or writes directly, with the reason and the service call that would replace it in a split (D17) |
| [journeys.md](journeys.md) | The two published lead-to-invoice journeys, the standalone CRM journeys used as acceptance references, and the video exclusion |
| [acceptance-cases.md](acceptance-cases.md) | Acceptance cases and rollback owners for both legacy profiles, CRM only, ERP only and the bundle |
| [audit-evidence-format.md](audit-evidence-format.md) | The stock evidence export for an auditor (P26.3): the five CSV files, the manifest, the controls and how a reader checks a set |
| [nap-responsibilities.md](nap-responsibilities.md) | Taxpayer, issuer, filer and outlet kept apart; each direct-submission claim classified by evidence |
| [bulgaria-roadmap.md](bulgaria-roadmap.md) | Research of 30 December 2026, not reviewed by an accountant: what Bulgarian law asks of a VAT-registered company with employees, which state services software may file to, and a plan for running such a company from Inflect Business. A historical record, not kept up to date |
| [sales-metrics.md](sales-metrics.md) | CRM's sales metric dictionary (P11.1): owner, scope, time basis, denominator, exclusions and freshness of the six report figures, held to the code by a test |
| [islestone-module.md](islestone-module.md) | How Islestone, the project-management product, becomes a fifth module (owner decisions 798 to 802, 2026-12-17): its identity, every subsystem's disposition, its own work-item engine beside the Task engine (D11 reversed), the module role layer, the pull requests and Islestone's retirement, and the owner's decisions 807 to 862 on its questions |

The tests that hold the two data files:

```bash
npx jest tests/unit/module-ownership-map.test.ts tests/unit/legacy-edition-access-baseline.test.ts
```

The module gate and registry (P01.1, `src/lib/modules/`), the switcher and
module frame (P01.2) and the two slices (P01.3) are held by:

```bash
npx jest tests/unit/module-gate.test.ts tests/unit/module-registry.test.ts \
  tests/unit/module-navigation.test.ts tests/unit/module-preview-usecases.test.ts \
  tests/unit/edition-route-walk.test.ts tests/rendered/module-switcher.test.tsx \
  tests/rendered/module-frame.test.tsx tests/rendered/crm-accounts-round-trip.test.tsx \
  tests/rendered/command-palette-recents-scope.test.tsx
```

### Open decisions

| Id | Question | Needed by | Fallback in force |
|---|---|---|---|
| U01 | Which views and actions does a signed-in role have in the reference product? | P00 (stays open) | Reference labelled public; Inflect defines its own permissions |
| U02 | Is a sales order mandatory before invoicing? | P06 | Manual handoff with finance review |

### Decided

The owner answered these on 2026-12-12 unless a row says otherwise, each with the recommended option. The
phase named applies the answer.

| Id | Question | Applied by | Decision |
|---|---|---|---|
| U19 | Where do pre-production tests run? | P01, P13 | No staging deployment. Pre-release work runs behind feature flags in production, switched on only for internal workspaces, with every external effect off |
| U20 | Do OWNER and ADMIN see payroll and bank data by default? | P02 | No. Payroll and bank keys are off for OWNER and ADMIN until granted explicitly, and the grant is audited |
| U21 | Which retention period applies to each ERP record? | P14 | The statutory minimums: accounting registers, statements and tax documents 10 years, payroll records 50 years; every other record is purged 90 days after soft deletion, as today |
| U22 | Is ERP HR the source of record, or does an HRIS stay authoritative? | P22 | The HRIS stays the record for `Employee`. ERP employment links to it by id, read-only, and never writes `Employee.status` |
| U16 | Which modules may one organization combine? | P12 | Any mix of GRC, CRM and ERP, and of PM with them (decision 862). An audit firm's organization is refused all three modules (decided 2026-12-22) |

P00 depends on none of U19 to U22.

## Roadmap (future direction)

| Phase | Scope |
|---|---|
| P01 | Module manifests and the deny-by-default module gate (P01.1), the switcher and rails (P01.2), synthetic CRM and ERP slices (P01.3); P01.H hardening |
| P02 | Policy mode and module grants, payroll and bank permission keys |
| P03–P13 | CRM, ending with the CRM-only release on external books |
| P14–P26 | ERP: accounting, VAT, close, SAF-T, finance, HR and payroll, inventory |
| P27 | Native books cutover and the ERP release |
| P28–P38 | Running a Bulgarian services company: VAT by hand, 2027 rules, direct filing, and the company's own papers (P38, on the compliance side, works with CRM and ERP off) |

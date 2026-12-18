# 2026-12-18 — The PM module's skeleton (F1)

**Commit:** F1 of the Islestone module map (`docs/inflect-business/islestone-module.md`).

## Design

The module gets the same frame CRM and ERP have: a home under `/t/<slug>/pm`
behind the module gate, an access route the frame asks before showing a page
restored from a cache, an organization page listing the workspaces that use
it, and a rail. What differs is where its keys come from: the person's role in
the module (decision 802), so the gate is two questions, "does the workspace
hold PM" and "does the person hold `pm.view`", not one.

Islestone's sidebar has groups and entries shown per person (D4). The manifest
type now says both: an entry may name its group's heading and the key that
shows it. The rail groups by heading in order of first appearance and leaves
out what the person cannot open. That is presentation only; each page's gate
decides.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/pm/policy.ts` | `pmGate`, `assertPm`, `holdsPmKey` |
| `src/app-layer/usecases/pm/access.ts` | `confirmPmAccess`: the gate and `pm.view` |
| `src/app/api/t/[tenantSlug]/pm/access/route.ts` | The access probe |
| `src/app/t/[tenantSlug]/(app)/pm/` | The frame and the home |
| `src/app/org/[orgSlug]/(app)/pm/` | The organization page |
| `src/lib/modules/manifest-types.ts`, `navigation.ts` | `sectionKey`, `permission`, `railGroups`, `holdsDottedKey` |
| `src/lib/modules/gate.ts` | `heldModulesKey`, `heldGrantedModulesOfKey` |
| `src/components/modules/` | The rail's sections; held modules from every root |
| `src/lib/modules/pm/manifest.ts`, `jobs.ts` | The module's registrations |

## Decisions

- **Two client readers named CRM and ERP.** `useHeldModules` and the
  palette's scope bridge read `modules.crm` and `modules.erp`, so a workspace
  holding only PM drew no switcher and no rail, and the switcher never marked
  PM current. The server side was already data-driven; the client now is too,
  through one string key over every root, so the next module needs no edit.
- **`pm.view` on the home, not just the gate.** An inflect member whose module
  role holds nothing (an AI_ADMIN, decision 817) would otherwise reach an empty
  frame; the access probe and the home refuse them with an audited 403.
- **No new schema convention.** P6 already fixed the file names, the schema
  and the `Pm` prefix, and a guard holds them.

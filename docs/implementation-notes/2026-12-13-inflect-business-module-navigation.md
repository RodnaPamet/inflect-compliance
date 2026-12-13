# 2026-12-13 — Inflect Business P01.2 and P01.3: module navigation and the first slices

**Commit:** see the P01 pull request (`feat(modules): P01.2 and P01.3 …`).

## Design

P01.1 made `crm` and `erp` paths refuse every workspace without a grant. P01.2
gives a granted workspace a way in and out; P01.3 puts one synthetic page in
each module so the round trip can be tested.

```
sidebar ── ModuleSwitcher (held modules only; none held → not drawn)
   │          Compliance · CRM · ERP
   ▼
module open ── useModuleRail: the module's own rail replaces the product sections
   │
   ▼
(app)/crm/layout.tsx ── modulePageRefusalTarget('CRM', slug) ──► redirect dashboard
   │                     ModuleFrame renderId = randomUUID() per server render
   ▼
ModuleFrame ── first mount of a renderId: shown
           ── later mount (router cache) / bfcache restore: hidden until
              GET /api/t/<slug>/crm/access answers 200
           ── refusal: forgetModule, router.refresh, back to the dashboard
           ── records the module location (path + query) per tenant, user, module
```

- `src/lib/modules/navigation.ts` is pure: which modules a context holds,
  which module a pathname is in, the switcher entries and rails, and the
  validation of a remembered location (same tenant, same module root, no
  scheme, no `//`, no `..`).
- `src/components/modules/module-storage.ts` keeps one remembered location per
  tenant, user and module in `sessionStorage`. `forgetModule` removes it and
  every palette recent under that module's root.
- The command palette's recents key now names the user as well as the
  workspace (`recentsStorageKey(slug, userId)`), and `recentsVisibleFor` hides
  a recent whose module the workspace does not hold. `PaletteScopeBridge`
  publishes the scope from the tenant context and removes the old
  workspace-only key.
- The CRM accounts and ERP accounting pages read their fixtures through
  usecases (`usecases/crm/accounts-preview.ts`,
  `usecases/erp/accounting-preview.ts`) that assert read permission and the
  grant. Their GET routes do the same through `getTenantCtx`, which already
  refuses an ungranted module path before the usecase is reached.

## Files

| File | Role |
|---|---|
| `src/lib/modules/navigation.ts` | Pure navigation model and remembered-location validation |
| `src/lib/modules/module-page.ts` | Page refusal target for the module layouts (pure; the layout calls `redirect`) |
| `src/lib/modules/tenant-modules.ts` | `assertTenantHoldsModule`, the usecase assert |
| `src/components/modules/ModuleNavigation.tsx` | `ModuleSwitcher`, `useHeldModules`, `useModuleRail` |
| `src/components/modules/ModuleFrame.tsx` | The cache-aware guard and location recorder |
| `src/components/modules/module-storage.ts` | Remembered location and forgetting a module |
| `src/lib/palette/recents.ts`, `palette-scope.ts`, `PaletteScopeBridge.tsx`, `command-palette.tsx` | Recents scoped by workspace, person and held module |
| `src/components/layout/SidebarNav.tsx` | Switcher first, then the rail or the product sections |
| `src/app/t/[tenantSlug]/(app)/crm/**`, `erp/**` | Module layouts, homes and the two preview slices |
| `src/app/api/t/[tenantSlug]/{crm,erp}/**` | Access probes and the two preview reads |
| `src/app-layer/usecases/{crm,erp}/**` | Synthetic fixtures and the gated reads |
| `docs/inflect-business/ownership-map.json`, `legacy-access-baseline.tsv` | The new routes, owned by their modules, refused for every legacy profile |

## Decisions

- **The switcher is drawn only when a module is held.** A workspace with no
  grant sees exactly the sidebar it had before, so the change is invisible in
  production until an operator lists an internal workspace (U19).
- **Module links never prefetch.** A prefetch would pull a module's server
  payload into the router cache before the person asked for it, and the cache
  is what can show it again after the grant is withdrawn.
- **The frame trusts only the render the server just made.** A per-render id
  separates a fresh render from a cached copy, so a withdrawn module's
  titles and counts stay hidden after Back, and after a bfcache restore,
  until the access route confirms. A network failure keeps the content hidden
  and offers a retry; it never shows what it could not confirm.
- **Each module keeps its own location; nothing is shared.** Filters and the
  focused record are part of the location (`?status=…&account=…`), stored per
  tenant, user and module. Returning to CRM from ERP restores the CRM filter
  and focus without ERP reading them, and the palette shows no recent of a
  module the workspace no longer holds. D4 in `module-contracts.md` says this.
- **The slices are synthetic and read-only.** Twelve CRM accounts and a
  balanced ERP trial balance, defined in code, written nowhere, with no payroll
  account (U20: payroll needs its own permission and arrives with HR). Nothing
  is posted, sent or filed.
- **Every new route is a row in the legacy baseline, refused for every legacy
  profile.** The baseline helper now skips a reserved-root probe once the real
  route is on disk, so a slice replaces its probe rather than duplicating it,
  and a test holds that every row under a reserved root refuses every legacy
  profile.
- **The module pages are MAIN pages.** They are destinations of the module
  rail, which stands in the sidebar's place; the switcher, not a back link, is
  the way out of a module.

# 2026-12-13 — CRM's pipeline stages page in the admin console (P04.2c)

## Design

P04.2b gave CRM's admin section its routes and taught the module gate that
`admin/crm` is CRM's. This adds the page those routes serve and the one way the
admin landing links a module section.

```
admin landing  ── moduleAdminSections(held, holdsKey) ──►  "CRM" section
                     reads GRANTED_MODULE_MANIFESTS[m].adminNavigation      │
                                                                            ▼
(app)/admin/crm/layout.tsx  modulePageRefusalTarget('CRM')   (the grant)
(app)/admin/crm/page.tsx    gateAdminPage('/admin/crm')       (admin.view + crm.team_manage)
                            listCrmPipelines(ctx) → PipelineSettingsClient
                                                   │  SWR /crm/pipelines (seller API read)
                                                   └► /admin/crm/** writes (P04.2b)
```

The manifest gains `adminNavigation`: each entry names one of its own
`adminPages`, a label in the `modules` namespace and one of its own keys. The
landing reads it through `moduleAdminSections`, so a section appears only where
the workspace holds the module and the person holds the entry's key, under a
section titled with the module's name. The landing's legacy sections are still
filtered by edition; the module sections are not, because the module gate
already decided who holds them.

The page lists each pipeline's open stages in order, its two outcomes and its
retired stages. Every write names the pipeline version the page read; a 409
`CRM_STALE_VERSION` reloads the list and tells the person to make the change
again.

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/manifest-types.ts`, `crm/manifest.ts`, `erp/manifest.ts` | `adminNavigation` on the manifest; CRM lists its page |
| `src/lib/modules/admin-sections.ts` | `moduleAdminSections`: held modules × held keys |
| `src/app/t/[tenantSlug]/(app)/admin/page.tsx` | renders the module sections after the legacy ones |
| `src/app/t/[tenantSlug]/(app)/admin/crm/layout.tsx` | refuses a workspace without CRM (the grant) |
| `src/app/t/[tenantSlug]/(app)/admin/crm/page.tsx` | admin gate, server read, breadcrumbs |
| `.../admin/crm/PipelineSettingsClient.tsx` | the stage list and its writes |
| `.../admin/crm/SettingsNameModal.tsx`, `RetireStageModal.tsx` | one modal per file |
| `.../admin/crm/pipeline-settings-ui.ts` | pure helpers: order move, default destination, replace |
| `src/lib/crm/send.ts` | `crmSend` moved here from `crm/_shared` |
| `admin/_lib/admin-page-requirements.ts`, `src/lib/nav/*` | page registration |
| `docs/inflect-business/ownership-map.json`, legacy baseline | `page:admin/crm` is CRM's, REFUSE for every legacy profile |

## Decisions

- **The manifest declares the link, and nothing else adds one.** A pill typed
  into the landing's legacy sections would be filtered by edition, which says
  nothing about CRM, and would show to a person without the key. The registry
  test holds every entry to its own pages, its own keys and a label in both
  languages.
- **The page's layout asks the grant, the page asks the admin gate.** The
  `(app)` layout asks only the deployment flag; the module's own layouts ask
  the grant, so the section does too. `gateAdminPage` then refuses a person
  without `admin.view` and `crm.team_manage`, the keys the routes take.
- **One name dialog for three acts.** Adding a pipeline, adding a stage and
  renaming one are each one name; three dialogs would have been three primary
  buttons saying the same thing. The ceiling moved by one, with the reason in
  the guard.
- **Retiring always asks a destination.** The page does not know how many
  deals a stage holds; the server moves them only when there are any, and
  refuses a retirement without a destination when there are. The previous
  open stage is the default because a deal leaving a stage most often goes
  back, not forward.
- **A stale version is never retried alone.** Somebody else changed the order
  or the names; replaying the person's change on top could undo theirs. The
  page reloads and asks.
- **`crmSend` moved to `src/lib/crm/`.** A route surface never imports
  another's code (`admin` cannot import `crm/_shared`); `crm-ui.ts` re-exports
  it so the CRM screens' imports are unchanged.

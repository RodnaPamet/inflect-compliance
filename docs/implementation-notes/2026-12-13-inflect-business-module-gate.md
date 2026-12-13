# 2026-12-13 — Inflect Business P01.1: module registry and the deny-by-default module gate

**Commit:** see the P01.1 pull request (`feat(modules): …`).

## Design

CRM and ERP are reached only by grant (decision D3 of
`docs/inflect-business/module-contracts.md`). The Compliance edition admits
every tenant path and every merge deploys to production, so the gate had to
exist before the first `crm` or `erp` route.

```
request ──► edge middleware ── moduleRefusalFor(path) ──► 303 dashboard / 404
              │ (API keys skip the edge)
              ▼
         getTenantCtx / getLegacyCtx / tryApiKeyAuth
              │  assertModuleAdmitsRequest(ctx tenant slug, req)  ──► 404 MODULE_NOT_GRANTED
              │  assertEditionAdmitsRequest(...)                  (unchanged, asked after)
              ▼
         (app) layout: moduleRefusalFor(stamped path) ──► redirect dashboard
         module layouts (P01.3): modulePageRefusalTarget(module, slug)
```

- `src/lib/modules/gate.ts` is pure and client-safe. It decides which paths
  need a grant; whether a workspace holds one is the caller's input.
- `src/lib/modules/tenant-modules.ts` is the one reader of the grant source.
  Until P02 builds grant rows, that source is the deployment's allowlist of
  slugs (`MODULE_PREVIEW_CRM_TENANTS`, `MODULE_PREVIEW_ERP_TENANTS`), per U19:
  pre-release work runs behind flags in production on internal workspaces.
- `src/lib/modules/registry.ts` registers the CRM and ERP manifests, GRC and
  Audit as tagged in place by `ownership-map.json`, and the platform services.

## Files

| File | Role |
|---|---|
| `src/lib/modules/gate.ts` | Path classification and the refusal decision |
| `src/lib/modules/tenant-modules.ts` | Grant source reader, edge/layout helper, server assert |
| `src/lib/modules/manifest-types.ts`, `registry.ts`, `crm/manifest.ts`, `erp/manifest.ts` | Manifests and registry |
| `src/middleware.ts` | Block 4c, before the tenant-access and edition gates |
| `src/app-layer/context.ts` | The assert in `getTenantCtx`, `getLegacyCtx`, `tryApiKeyAuth`, before the edition |
| `src/app/t/[tenantSlug]/(app)/layout.tsx` | Page refusal before the edition check |
| `src/env.ts` | The two allowlist variables |
| `tests/helpers/module-ownership.ts` | The baseline asks the module gate first |
| `docs/inflect-business/legacy-access-baseline.tsv` | The eight reserved-root rows read `REFUSE` for every profile |

## Decisions

- **Deny by default, three ways.** Roots match case-insensitively after
  decoding (`/t/a/%63rm`, `/t/a/CRM`); a tenant or org path that cannot be
  decoded, or decodes to `.`/`..`, is refused; a module root outside the
  workspace tree (`/api/crm`, `/org/x/erp`) is refused for everybody.
- **404 for APIs, the dashboard for pages.** A module the workspace does not
  hold does not exist for it. Pages redirect 303 to the dashboard, as the
  edition gate does, so the neutral screen is one the workspace already has.
- **The edge needs no claim.** The grant source is deployment configuration
  until P02, so the edge decides from the URL alone and refuses regardless of
  membership. A non-member is then refused by the tenant-access gate on the
  dashboard request.
- **The server compares the context's workspace with the path's.** A key or
  session resolved for one workspace never opens another workspace's module,
  even when both are allowlisted.
- **A grant never widens the edition.** The edition gate still runs after the
  module gate, so an audit firm named in an allowlist is still refused.
- **Import boundaries are another thread's.** The ESLint rule
  `local/module-boundaries` (module-boundary checks work) covers P01's
  "forbidden imports"; this change adds no import guard of its own.

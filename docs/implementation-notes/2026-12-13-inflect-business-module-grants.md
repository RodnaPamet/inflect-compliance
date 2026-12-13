# 2026-12-13 — Inflect Business P02.1a: module grants on the organization

**Commit:** see the pull request that adds this note.

## Design

Owner decision U26 sets the hierarchy module → organization → workspace. A
module (CRM, ERP) is granted to an ORGANIZATION; each of its live workspaces
holds it unless an organization admin switched it off there.

```
edge (middleware, (app) layout)      server (context builders, module layouts, usecases)
  release flag only, no DB    ──►      flag  ∧  live OrganizationModuleGrant  ∧  ¬TenantModuleOptOut
  src/lib/modules/tenant-modules.ts    src/lib/server/module-grants.server.ts
```

- `OrganizationModuleGrant` (org-scoped, unique per organization and module,
  withdrawn by stamping `revokedAt`, CHECK revokedAt ≥ grantedAt) and
  `TenantModuleOptOut` (tenant-scoped, RLS forced, unique per workspace and
  module) live in `prisma/schema/modules.prisma`.
- `module-grants.server.ts` is the one access reader. It asks the flag first,
  so a workspace the flag does not name (every workspace in production) costs
  no query; then at most two bounded reads. `org-modules.server.ts` answers the
  organization console's questions through the same `heldByWorkspace`.
- `usecases/org-module-grants.ts` is the one writer: the platform operator's
  grant command (platform key, `POST /api/admin/organizations/:slug/modules`)
  and the organization's per-workspace switch (`canManageModules`,
  `PUT /api/org/:slug/modules`). Four new `OrgAuditAction` values record every
  change on the organization's hash-chained trail.
- The context builders, the four module usecases and the module layouts now
  await the server reader; the edge keeps its database-free flag check.

## Files

| File | Role |
|---|---|
| `prisma/schema/modules.prisma`, migration `20261213120000_organization_module_grants` | The two tables, the `GrantedModule` enum, four org audit actions |
| `src/lib/modules/tenant-modules.ts` | Reduced to the edge-safe release flag (`moduleFlagAdmits`) |
| `src/lib/server/module-grants.server.ts` | The access reader and the API / data / page gates |
| `src/lib/server/org-modules.server.ts` | The organization's view, on grants |
| `src/app-layer/usecases/org-module-grants.ts` | The one writer: grant command, workspace switch, settings read |
| `src/app/api/admin/organizations/[slug]/modules/route.ts` | Platform operator's grant route |
| `src/app/api/org/[orgSlug]/modules/route.ts` | Organization's settings read and per-workspace switch |
| `src/lib/permissions.ts` | `canManageModules` (ORG_OWNER, ORG_ADMIN) |
| `tests/guards/module-grant-single-seam.test.ts` | One writer, one access reader, the two routes' shape |

## Decisions

- **The release flag stays a required term.** U19 runs pre-release work
  behind flags in production; a grant alone must not open a module before its
  release. The flag is removed per module at general availability, as a
  reviewed change to `tenant-modules.ts`.
- **A workspace with no organization holds nothing.** U26 grants to an
  organization; D2's sentence about direct workspace grants was replaced, and
  the PR records it as an assumption.
- **An audit-edition organization is refused a grant** (409,
  `MODULE_NOT_OFFERED_TO_EDITION`), following the proposed answer to U16,
  which is still open. The edition gate refuses module paths in that edition
  anyway, so a grant there would read as access it is not.
- **Granting is the platform operator's, switching off is the
  organization's.** The switch only narrows; an organization cannot give
  itself a module it has not bought.
- **The settings read ignores the flag.** The organization console shows what
  was granted and switched, not what is released yet; access decisions never
  read through it.
- **Opt-out UI is deferred** to the shared admin console (D12, U24); the route
  and usecase are in place for it.

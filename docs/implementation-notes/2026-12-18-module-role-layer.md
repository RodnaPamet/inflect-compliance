# 2026-12-18 — The module role layer, deploy 1 (P4)

**Commit:** pull request P4 of `docs/inflect-business/islestone-module.md`

## Design

Owner decision 802 keeps Islestone's roles as roles within the PM module,
beside a person's inflect role. A layered module's permission domains (`pm`,
`pm_…`) are part of `PermissionSet`, all false in every inflect role's set,
and laid from the member's role in the module:

    inflect role / custom role ──► set
    TenantModuleRole row, else default (817) ──► withModuleRoles(set)
    restricted keys (U20) ──► withRestrictedAccess
    held modules ──► withHeldModules   (the caller's, which knows the workspace)

`permissionsForMembership` is the one path. `resolveTenantContext` folds its
inline copy into it; the member, initiator and automation contexts read the
rows; a system job holds the layer's system role. `ctx.moduleRoles` carries
the resolved roles of the held layered modules.

## Files

| File | Role |
|---|---|
| `src/lib/modules/pm/contract/roles.ts` | PM's domains, role sets, default and resolution (the module's contract) |
| `src/lib/modules/role-layers.ts` | The layer registry Platform reads |
| `src/lib/permissions.ts` | The domains in the schema; `withModuleRoles`, `resolveModuleRoles`, `systemModuleRoles`, `moduleRoleOf`; custom roles refuse and ignore module keys |
| `prisma/schema/modules.prisma`, migration `20261218130000_tenant_module_role` | The table, its role CHECK, the two confined-role triggers, RLS |
| `src/lib/tenant-context.ts`, `src/app-layer/context*.ts`, `src/app-layer/automation/action-executor.ts` | The resolvers |
| `src/app/t/[tenantSlug]/(app)/admin/roles/page.tsx` | The grid offers no module key |

## Decisions

- **Absent rows fail closed.** A caller that did not read the rows gets no
  module key, never the default. The default would widen a member an admin
  had narrowed, and every caller that predicts another member's inflect keys
  (reviewer and requestee eligibility, the ownership transfer) can then stay
  as it was without a query.
- **The confined-role rule is two triggers, not a CHECK.** A CHECK cannot read
  the membership. One trigger refuses the row, and the other refuses moving a
  membership that has one into a confined role. The reader also resolves a
  confined role to none.
- **`withHeldModules` keeps the caller's object when nothing is true.** The
  layered domains are all false in every inflect role's set. Copying the set
  to switch them off again would change identity for no reason, and a test
  holds that identity.
- **No writer in this deploy.** P5 adds `setMembershipModuleRole`. Until then
  the table is empty, and every member resolves to the default.

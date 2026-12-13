# 2026-12-13 — Inflect Business P02.1b: the explicit module policy

**Commit:** P02.1b, explicit module policy on the organization (pull request
named in the merge commit).

## Design

An organization is in one of two module policy modes (decision D2 of
`docs/inflect-business/module-contracts.md`):

```
LEGACY    every organization before P02: its edition decides, plus any module granted
EXPLICIT  an organization made for CRM or ERP: Platform surfaces + held modules, no GRC, no Audit
```

The mode is `Organization.modulePolicy` (default `LEGACY`), inherited by every
workspace of the organization, as grants are (U26). A workspace with no
organization is `LEGACY`.

Where it is asked, always after the module gate and before the edition gate,
because the Compliance edition admits every tenant path:

| Layer | Reads the mode from | Refusal |
|---|---|---|
| Edge middleware, gate 5a-policy | the membership claim (`modules: 'EXPLICIT'`) | API 404, page 303 to `/t/<slug>/tasks` |
| `getTenantCtx`, `getLegacyCtx`, an API key's context | the organization row, via `assertModuleAdmitsRequest` | 404 `MODULE_NOT_GRANTED` |
| `(app)` layout | the organization row, via `explicitPolicyRefusesPage` | redirect to `/t/<slug>/tasks` |

The server reads the mode only for a path explicit mode would refuse, so a
Platform path costs no query, and an ungrouped workspace costs none either.

`src/lib/modules/policy.ts` holds the allowlists (tenant page roots, admin page
sections, tenant API roots, admin API sections, flat API roots and the
two-segment flat families). A unit test holds each one equal to the roots the
ownership map gives to `PLATFORM`.

## Files

| File | Role |
|---|---|
| `prisma/schema/enums.prisma`, `auth.prisma` | `ModulePolicyMode`, `Organization.modulePolicy`, `ORG_MODULE_POLICY_EXPLICIT` |
| `prisma/migrations/20261213130000_organization_module_policy/` | column, one-way trigger, audit action |
| `src/lib/modules/policy.ts` | pure, edge-safe allowlists and path rules |
| `src/lib/server/module-grants.server.ts` | the server's reader of the mode; API and page gates |
| `src/middleware.ts` | gate 5a-policy |
| `src/auth.ts` | the claim's `modules: 'EXPLICIT'` |
| `src/app/t/[tenantSlug]/(app)/layout.tsx` | the page gate |
| `src/app-layer/usecases/org-module-grants.ts` | `setOrganizationModulePolicyAsPlatform`, the only writer |
| `src/app/api/admin/organizations/[slug]/module-policy/route.ts` | platform-key route |

## Decisions

- **The mode lives on the organization**, not the workspace, because grants do
  (U26). Workspaces created later inherit it with no extra write.
- **EXPLICIT only for an organization with no workspace at all**, soft-deleted
  ones included. Converting an organization in use would strip GRC from
  workspaces that rely on it; an organization made for CRM starts empty. The
  write is conditional on both facts. A workspace committed in the same
  instant can still land under the new mode; it is new and empty, the same as
  one created a minute later.
- **One-way**, held twice: the command refuses `LEGACY` on an explicit
  organization, and the trigger `organization_module_policy_one_way` refuses
  the move for every writer. Revoking the last grant leaves the organization
  explicit, reaching the Platform alone.
- **The mode is stored apart from the grants**, so "no grants" is never read as
  "legacy".
- **Explicit reaches the Platform surfaces, not just account settings.** The
  P00 acceptance case said "account settings"; U23 (one task engine) and U24
  (one admin console) make tasks, calendar, notifications and the admin
  console Platform, and the map says so.
- **GRC is not grantable yet.** An organization wanting GRC and a module stays
  `LEGACY`. The edition writer is unchanged; an explicit organization moved to
  the audit edition gets the intersection of both gates.
- **An audit-edition organization is refused** explicit mode, as it is refused
  grants (U16, proposed answer).
- **Unknown values narrow.** A stored or claimed value this build does not know
  reads as `EXPLICIT`, and a named organization that cannot be read is
  `EXPLICIT`.
- **Module roots are admitted by the policy** and left to the module gate, so
  the two gates never disagree about a CRM or ERP path.
- **Deferred to P02.2**: side doors (MCP, A2A, device tokens, trust centre and
  the rest of `sideDoorTenantWhere`), sidebar filtering for explicit
  workspaces (the shell's bundle headroom is about 2 KB), the organization
  console for explicit organizations, search by source module, and jobs.
